/**
 * Every call to an account a person connected starts here: Google's, since wave 4 their
 * Microsoft, Slack and Notion, and since wave 7 their HubSpot. The market is asked on every call, the grant is read from its
 * sealed row and renewed under the row's lock when it is close to running out, and only then
 * does the call go through the port, with the turn's own control and an access that names the
 * provider, so the gate sends it to that provider's adapter and no other. What a vendor sends
 * back never passes through here: it goes to the tool, and then through `read.ts`.
 *
 * A connection starts with reading only. A tool that needs more asks for it by name, and the
 * person gets a new link that asks the vendor for that and keeps what they already allowed. An
 * ability whose scope the founders have not added to our client yet is never asked for: the tool
 * says so, and sends no link (wave 9, 9E, decision WA2).
 *
 * A person can have several accounts at a provider (WA3). A tool call that names one (`account`,
 * read through `accounts.ts`) uses it; one that names none uses the account they prefer.
 */
import type { SessionContext } from "eve/context";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { ApprovalContext, ApprovalPolicy } from "eve/tools/approval";
import type { ToolContext } from "eve/tools";
import { appCatalogue } from "@config/settings";
import { appErrorCodes } from "@core/ports/apps";
import type { Ctl } from "@core/ports/common";
import { PortError } from "@core/ports/common";
import type {
  ConnectorAbility,
  ConnectorAccess,
  ConnectorProvider,
} from "@core/ports/connector";
import { readAbilities } from "@core/ports/connector";
import { readAheadRenewal, readAheadWork } from "@core/speed/speculation/kinds";
import {
  activeAppAccount,
  appStatesOf,
  markAppReconnect,
  standingAppAccountId,
} from "@db/services/app-connections";
import type { AppConnectionRow } from "@db/services/app-connections";
import { db } from "@db";
import {
  listConnectorAccounts,
  readConnectorAccount,
  renewConnectorAccount,
} from "@db/services/connectors";
import { workAnswersTheirTurn } from "@db/services/tasks";
import { databaseCounter, relayHold } from "@agent/lib/apps/run/caps";
import {
  firstReadOutcomeOf,
  noteFirstRead,
} from "@agent/lib/apps/connection/first-read";
import {
  heldOutlookNote,
  heldOutlookWords,
  tooLargeNote,
} from "@agent/lib/apps/run/refusals";
import { requirePort, turnStack } from "@agent/lib/turn-stack";
import { workMailboxOf } from "@agent/lib/work/mailbox";
import { resolveModeValue } from "@agent/lib/mode";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import {
  answeredByGrant,
  noteAskedCall,
  noteNeededAbilities,
  noteWaitingCall,
} from "@agent/lib/messaging/grant-answers";
import type { LinkGrant } from "@agent/lib/messaging/grant-answers";
import { chosenAccount } from "./accounts";

export const googleProvider = "google";

/** Renew a little ahead, so a call does not start on a token about to run out. */
const renewAheadMs = 60_000;

type SessionAuth = SessionContext["session"]["auth"];

/** The account the person has here, from whoever this turn or this worker is for. */
export function connectionOwner(auth: SessionAuth) {
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  return principal?.replace(/^better-auth:/u, "");
}

/** What the model calls to send a link for this provider, and how it names the account. */
function connectCall(
  provider: ConnectorProvider,
  ability?: ConnectorAbility | readonly ConnectorAbility[],
  account?: string
) {
  const asked = ability === undefined ? [] : [ability].flat();
  const abilities =
    asked.length > 0
      ? ` with abilities [${asked.map((one) => `"${one}"`).join(", ")}]`
      : "";
  // One of several accounts goes by its name, so the link reaches that one (WA3).
  const which =
    account === undefined || account === "primary"
      ? ""
      : ` and account "${account}"`;
  return provider === "google"
    ? `google-connect${abilities}${which}`
    : `connect-account with provider "${provider}"${abilities}${which}`;
}

const accountNames: Readonly<Record<ConnectorProvider, string>> = {
  google: "Google",
  microsoft: "Microsoft (Outlook)",
  slack: "Slack",
  notion: "Notion",
  hubspot: "HubSpot",
  attio: "Attio",
  affinity: "Affinity",
  linkedin: "LinkedIn",
  granola: "Granola",
  fathom: "Fathom",
  fireflies: "Fireflies",
  linear: "Linear",
  github: "GitHub",
  stripe: "Stripe",
  salesforce: "Salesforce",
};

/** What a scope still waiting on the founders is for, in the person's words (WA2). */
const waitingFor: Partial<Record<ConnectorAbility, string>> = {
  "files.read": "Google Docs, Sheets and Slides",
  "files.write": "Google Docs, Sheets and Slides",
  "tasks.read": "Google Tasks",
  "tasks.write": "Google Tasks",
};

/**
 * Said to the model when an ability's scope has not been added to our client at the vendor: no
 * link can ask for it, so none is sent, and the person hears it plainly (WA2).
 */
class ScopeNotAddedError extends Error {
  constructor(ability: ConnectorAbility, provider: ConnectorProvider) {
    const what = waitingFor[ability] ?? ability;
    super(
      `${what} needs one more ${accountNames[provider]} permission that hasn't been added to this deployment's ${accountNames[provider]} app yet. Its operator adds it in ${accountNames[provider]}'s console, so no link can ask for it now and none was sent. Nothing has happened. Tell them that in one line, and offer what works now instead: the file itself in this chat, or a reminder from me.`
    );
    this.name = "ScopeNotAddedError";
  }
}

/** Said when they named an account they do not have here, with the names they do have. */
class NoSuchAccountError extends Error {
  constructor(
    provider: ConnectorProvider,
    named: string,
    names: readonly string[]
  ) {
    super(
      `They have no ${accountNames[provider]} account called "${named}" here. Their ${accountNames[provider]} accounts here are called: ${names.map((name) => `"${name}"`).join(", ")}. Ask which one they meant, or offer to connect another and call it "${named}". Nothing has happened yet.`
    );
    this.name = "NoSuchAccountError";
  }
}

/**
 * Said to the model. It says what to do next, and never why in a vendor's words. Connecting for
 * the first time, or again, names a write the ask needs, so one link and one consent cover it
 * rather than a read-only link and then a second one (decision RH6).
 */
class ConnectionNeededError extends Error {
  readonly ability: ConnectorAbility;
  readonly kind: "none" | "more" | "lapsed";
  readonly provider: ConnectorProvider;
  /** Their own name for the account, where one was picked. */
  readonly account: string | undefined;

  constructor(
    ability: ConnectorAbility,
    kind: "none" | "more" | "lapsed",
    provider: ConnectorProvider = "google",
    name?: string,
    /** The reconnect line with its fresh link is already in the reply (GPU17). */
    lineCarried = false
  ) {
    const account = accountNames[provider];
    const writing = readAbilities.includes(ability) ? undefined : ability;
    super(
      kind === "more"
        ? `Their ${account} connection does not allow ${ability} yet. If they want this done, call ${connectCall(provider, ability, name)} so they get a link to allow it, and tell them that is what it is for. Nothing has happened yet.`
        : kind === "lapsed"
          ? lineCarried
            ? lapsedWithLine(account)
            : `Their ${account} connection has lapsed, so nothing could be read or done. Call ${connectCall(provider, writing, name)} if they want to connect it again. Nothing has happened yet.`
          : `They have not connected a ${account} account. If they want this, call ${connectCall(provider, writing)}, which sends them a link of their own that covers this too. Nothing has happened yet.`
    );
    this.name = "ConnectionNeededError";
    this.ability = ability;
    this.kind = kind;
    this.provider = provider;
    this.account = name;
  }
}

/**
 * Said to the model when an Outlook the app-connection service holds refused a call (OLK8): one of
 * the fixed lines in `heldOutlookWords`, which names no service and never sends them to a link
 * that cannot help. It keeps the refusal's code, where there was one, for a caller that decides by
 * it and not by the words (OLK29).
 */
class HeldAccountError extends Error {
  readonly code: string | undefined;

  constructor(words: string, code?: string) {
    super(words);
    this.name = "HeldAccountError";
    this.code = code;
  }
}

/** The relay's own limits for the month: its plan's calls, its pace, the spend ceiling. */
const relayLimitCodes: ReadonlySet<string> = new Set([
  appErrorCodes.planLimit,
  appErrorCodes.spendCeiling,
]);

/**
 * Whether a call on an Outlook the app-connection service holds was refused by the relay's own
 * limits for the month (OLK29), not by their mailbox or their connection: a watch puts its look
 * off then, and counts nothing toward stopping, since connecting again would change nothing.
 */
export function heldLimitOf(cause: unknown) {
  return (
    cause instanceof HeldAccountError &&
    cause.code !== undefined &&
    relayLimitCodes.has(cause.code)
  );
}

/**
 * Said to a job's worker or a routine, which connects nothing, where the person has no account at
 * that provider here (OLK21): an account they do not use is no gap in their ask, so it is left out
 * of what is handed back. Acceptance run 58's worker turned "they have not connected" into "I
 * couldn't find out: Outlook is not connected." for someone who uses Gmail. Written to move into
 * the prompt registry unchanged.
 */
class NothingThereError extends Error {
  constructor(provider: ConnectorProvider) {
    const account = accountNames[provider];
    super(
      `They have no ${account} account here, so there was nothing there to read, and nothing happened. Say nothing about ${account} in what you hand back unless their ask named it: an account they do not use is no gap in what they asked.`
    );
    this.name = "NothingThereError";
  }
}

/**
 * Said to a turn that asked Google's mailbox or calendar of someone whose mailbox is Outlook (ours
 * or one the connection service holds, OLK24): the mail desk's tools and a code job's bring take
 * Gmail when no provider is named, and "they have not connected a Google account" made the model
 * offer a Google link to someone who uses Outlook. Written to move into the prompt registry
 * unchanged.
 */
class OtherMailboxError extends Error {
  constructor(
    asked: ConnectorProvider,
    theirs: ConnectorProvider,
    /** A job's worker or a routine, which hands back what it read and connects nothing (OLK21). */
    reader: boolean
  ) {
    super(
      `They have no ${accountNames[asked]} account here: the mailbox and calendar they have are ${accountNames[theirs]}. Make the same call again on that one ("${theirs}"), or with its own tool where this one is ${accountNames[asked]}'s alone, ${reader ? `and say nothing about ${accountNames[asked]} in what you hand back unless their ask named it` : `and offer them no ${accountNames[asked]} link`}. Nothing has happened yet.`
    );
    this.name = "OtherMailboxError";
  }
}

/** A job's worker or a routine: a reader for them that connects nothing (OLK21). */
function readsForThem(auth: SessionAuth) {
  return (
    resolveModeValue(
      { session: { auth } },
      { "task-worker": true, "scheduled-worker": true }
    ) === true
  );
}

/** What the model is told when the reconnect line already carries the link (GPU17). */
function lapsedWithLine(account: string) {
  return `Their ${account} connection has lapsed, so nothing could be read or done. A short line with a fresh link to reconnect is already in your reply: say in a few words what you could not do, and add nothing about connecting or links. Nothing has happened yet.`;
}

/**
 * The reconnect line in this turn's reply (GPU14), for an account that runs out soon or has lapsed.
 * Loaded when asked, since its module reaches the connect desk, which reaches this one.
 */
async function lineInReply(input: {
  readonly auth: SessionAuth;
  readonly userId: string;
  readonly provider: ConnectorProvider;
  readonly state: "soon" | "lapsed";
  readonly account?: string | undefined;
}) {
  const { reconnectLine } = await import("./reconnect");
  const outcome = await reconnectLine(input);
  // "already_told": an earlier call this turn reserved the line for this account, so it is in this
  // reply already, and the model must not offer a second link (gpcold).
  return (
    outcome === "rode" || outcome === "alone" || outcome === "already_told"
  );
}

/**
 * A tool's approval, after its connection is checked for what the question would promise (OQ5):
 * a call it cannot make is told to the model instead of asked. It only adds a refusal ahead of the
 * tool's own decision, and a look that fails leaves that decision as it was. Its own judge, as
 * `probe` where the policy has one (MY9), is the probe of `waitForGrant` (MX1), so a policy that
 * asks by rule and has none never has its call named in a link.
 */
export function connectionFirst<
  TInput,
  TPolicy extends {
    readonly request: ApprovalPolicy<TInput>;
    readonly probe?: ApprovalPolicy<TInput>;
  },
>(
  policy: TPolicy & {
    readonly request: ApprovalPolicy<TInput>;
    /** Its judge as a link's proof, with no plain question by rule or step (MY9). */
    readonly probe?: ApprovalPolicy<TInput>;
  },
  need: {
    readonly provider: ConnectorProvider;
    readonly ability: ConnectorAbility;
    /** What it is for, in a few words after "which you need to". */
    readonly why: string;
    /** Which of their accounts the call names, from its input. */
    readonly account?: (
      input: ApprovalContext<TInput>["toolInput"]
    ) => string | undefined;
    /**
     * What the call would do, in our words after "I'll", for the link to name (MZ1). Without it,
     * the link names nothing and the call asks again once connected.
     */
    readonly shown?: (call: ApprovalContext<TInput>) => Promise<string>;
  }
): TPolicy {
  return {
    ...policy,
    request: async (call: ApprovalContext<TInput>) => {
      const lacks = await connectionLacks(
        call,
        need.provider,
        [need.ability],
        need.why,
        need.account?.(call.toolInput)
      ).catch(() => undefined);
      if (lacks !== undefined) {
        return waitForGrant(
          call,
          policy.probe ?? policy.request,
          lacks,
          need.shown,
          {
            provider: need.provider,
            abilities: [need.ability],
            account: need.account?.(call.toolInput),
          }
        );
      }
      const verdict = await goOnGrant(call, await policy.request(call));
      // The question says what the link would have: its words are read before it (MZ1). The call
      // is kept on the turn as asked, so a link this turn still sends, should the vendor refuse the
      // permission after their yes, is read past our question to their ask (SXS2-C2-2).
      if (verdict === "user-approval") {
        await need.shown?.(call).catch(() => undefined);
        await noteAskedCall(
          call.session.auth,
          call.toolName,
          jsonObjectSchema.safeParse(
            JSON.parse(JSON.stringify(call.toolInput ?? null))
          ).data
        );
      }
      return verdict;
    },
  };
}

/**
 * A call that lacks a permission (MZ1). The link names it only where the permission is the one
 * reason it cannot run (MX1), and that takes positive proof: `probe`, its judge asked as if the
 * permission were there, with no question by rule and no step check (whose only question is the
 * plan the link names, MY9), lets it go on their own words. A call that probe holds for anything
 * (where a value came from, an act they did not ask for, a sender not in their words)
 * or cannot read is never named and never runs on a code: the link goes alone, and once connected
 * the call asks its own question with its reason, as before MZ1. A refusal stays a refusal. A
 * link binds it only where that link grants `need` (MX2). A look at its words that fails only
 * leaves it to ask later.
 */
export async function waitForGrant<TInput>(
  call: ApprovalContext<TInput>,
  probe: ApprovalPolicy<TInput>,
  lacks: string,
  shown: ((call: ApprovalContext<TInput>) => Promise<string>) | undefined,
  need: LinkGrant
) {
  const denied = { type: "denied" as const, reason: lacks };
  const verdict = await Promise.resolve(probe(call)).catch(() => denied);
  if (verdict !== "not-applicable") {
    // A refusal stays a refusal; any other verdict is a reason besides the permission.
    return verdict !== "user-approval" &&
      judgeRefusal.safeParse(verdict).success
      ? verdict
      : denied;
  }
  const words = await shown?.(call).catch(() => undefined);
  if (words !== undefined) {
    noteWaitingCall(
      call.session.auth,
      call.toolName,
      jsonObjectSchema.safeParse(
        JSON.parse(JSON.stringify(call.toolInput ?? null))
      ).data,
      words,
      need
    );
  }
  return denied;
}

/** A judge's refusal, with its reason for the model. */
const judgeRefusal = z.looseObject({
  type: z.literal("denied"),
  reason: z.string(),
});

/** Once connected: a question the link already asked goes on the code typed back (MZ1). */
export async function goOnGrant<TInput>(
  call: ApprovalContext<TInput>,
  verdict: Awaited<ReturnType<ApprovalPolicy<TInput>>>
) {
  if (
    verdict === "user-approval" &&
    (await answeredByGrant(
      call.session.auth,
      call.toolName,
      jsonObjectSchema.safeParse(
        JSON.parse(JSON.stringify(call.toolInput ?? null))
      ).data,
      call.callId
    ))
  ) {
    return "not-applicable" as const;
  }
  return verdict;
}

/**
 * A call that went ahead, asked and said yes to or needing no question, and then could not run only
 * because their connection lacks a permission (SXS2-C2-1): the account's row said it had it, or
 * there was no account to look at before asking. Its yes covers it, so it waits for the link this
 * turn sends as a call `connectionFirst` held would (MZ1, MX2): that link names it, and the code
 * typed back runs it with no second question. Before, the yes was spent on the failed call and the
 * same question came again after the sign-in (scenario 17). Anything else is thrown as it was, and
 * a lapsed connection is a reconnect, which names no call.
 */
export async function yesWaitsForGrant<T>(
  ctx: Pick<ToolContext, "session">,
  call: {
    readonly tool: string;
    readonly input: unknown;
    /** What it does, in our words after "I'll", for the link to say. */
    readonly words: () => Promise<string>;
  },
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    if (cause instanceof ConnectionNeededError && cause.kind !== "lapsed") {
      const words = await call.words().catch(() => undefined);
      if (words !== undefined) {
        noteWaitingCall(
          ctx.session.auth,
          call.tool,
          jsonObjectSchema.safeParse(
            JSON.parse(JSON.stringify(call.input ?? null))
          ).data,
          words,
          {
            provider: cause.provider,
            abilities: [cause.ability],
            account: cause.account,
          }
        );
      }
    }
    throw cause;
  }
}

/**
 * The provider whose sign-in lapsed or was refused, where that is why a call could not run, or
 * undefined (ae-r2, AE60): a background watch parks on it instead of counting a failure.
 */
export function lapsedProviderOf(cause: unknown) {
  return cause instanceof ConnectionNeededError && cause.kind === "lapsed"
    ? cause.provider
    : undefined;
}

/**
 * Whether a call failed only because its answer was more than one read takes (RLY9, RLY51), on our
 * own grant (`connector.too_large`) or through the app-connection service, where the refusal comes
 * wrapped in the held account's line with its code kept: no fault of their connection, so a read
 * may ask once more for less.
 */
export function answerTooLarge(cause: unknown) {
  const code =
    cause instanceof HeldAccountError
      ? cause.code
      : cause instanceof PortError
        ? cause.code
        : undefined;
  return code === appErrorCodes.tooLarge || code === "connector.too_large";
}

/** The words of an error that tells the model what to do about their connection, or undefined. */
export function connectionWordsOf(cause: unknown) {
  return cause instanceof ConnectionNeededError ||
    cause instanceof ScopeNotAddedError ||
    cause instanceof NoSuchAccountError ||
    cause instanceof HeldAccountError ||
    cause instanceof NothingThereError ||
    cause instanceof OtherMailboxError
    ? cause.message
    : undefined;
}

type ConnectedPort =
  | "mail"
  | "calendar"
  | "contacts"
  | "team-chat"
  | "notes"
  | "crm"
  | "marketing"
  | "social"
  | "files"
  | "tasks"
  | "meeting-notes"
  | "issues"
  | "code-host"
  | "payouts";

function isCode(cause: unknown, code: string) {
  return cause instanceof PortError && cause.code === code;
}

/**
 * Whether a person is waiting on this call (OLK5, OLK18): their own turn, or a job their own turn started
 * (start_task, or their yes to an offer), whose result goes back to them. A routine (its answered
 * question too), a scheduled report, an errand's later leg, a second look and any caller this
 * cannot place are background work, which an Outlook the connection service holds counts apart,
 * so they never spend the month a person's own asks rely on. A read that fails is background.
 */
async function askedByThem(auth: SessionAuth) {
  const mode = resolveModeValue(
    { session: { auth } },
    { interactive: "turn", "task-worker": "job" }
  );
  if (mode === "turn") return true;
  if (mode !== "job") return false;
  const worker = taskWorkerIdentity(auth);
  if (worker === undefined) return false;
  return workAnswersTheirTurn(db, worker.rootId).catch(() => false);
}

/**
 * Run one call on their own account. `execute` gets the market's gated port, their access and
 * the turn's control. A token the vendor refused is renewed once and the call tried again.
 */
export async function withConnectedAccount<T>(
  ctx: Pick<ToolContext, "session" | "abortSignal"> & {
    readonly callId?: string;
  },
  provider: ConnectorProvider,
  port: ConnectedPort,
  ability: ConnectorAbility,
  execute: (
    stack: Awaited<ReturnType<typeof turnStack>>["stack"],
    access: ConnectorAccess,
    ctl: Ctl
  ) => Promise<T>
) {
  await requirePort(ctx, port, `This ${accountNames[provider]} connection`);
  const userId = connectionOwner(ctx.session.auth);
  if (!userId) throw new Error("This only works for the person themselves.");
  const { stack, ctl } = await turnStack(ctx);
  const account = chosenAccount();
  try {
    const done = await onConnectedAccount({
      userId,
      provider,
      stack,
      ability,
      ctl: () => ctl(ctx.abortSignal),
      // Whether a person is waiting on it, from who this session is, never a constant: read only
      // where an Outlook the connection service holds serves the call (OLK18).
      asked: () => askedByThem(ctx.session.auth),
      execute,
    });
    // Its sign-in runs out within a day: the reply says so once, with a fresh link (GPU14).
    await lineInReply({
      auth: ctx.session.auth,
      userId,
      provider,
      state: "soon",
      account,
    });
    return done;
  } catch (cause) {
    if (cause instanceof ConnectionNeededError && cause.kind === "none") {
      const reader = readsForThem(ctx.session.auth);
      // Gmail asked of someone whose mailbox is Outlook: the same call there, and never a Google
      // link or a word about Google (OLK24).
      if (
        provider === googleProvider &&
        (port === "mail" || port === "calendar") &&
        (await workMailboxOf(userId).catch(() => googleProvider)) ===
          "microsoft"
      ) {
        throw new OtherMailboxError(provider, "microsoft", reader);
      }
      // A reader for them connects nothing: an account they do not have is left out (OLK21).
      if (reader) throw new NothingThereError(provider);
    }
    // What this call found the account lacks, so a link this turn sends may ask for it (SXSY4-1),
    // once the Outlook mailbox and the reader above have sent it elsewhere (SXR3I-2).
    if (cause instanceof ConnectionNeededError && cause.kind !== "lapsed") {
      await noteNeededAbilities(ctx.session.auth, provider, [cause.ability]);
    }
    if (
      cause instanceof ConnectionNeededError &&
      cause.kind === "lapsed" &&
      (await lineInReply({
        auth: ctx.session.auth,
        userId,
        provider,
        state: "lapsed",
        account: cause.account ?? account,
      }))
    ) {
      throw new ConnectionNeededError(
        cause.ability,
        "lapsed",
        provider,
        cause.account,
        true
      );
    }
    throw cause;
  }
}

/** The same, on their Google account, as every Google tool has called it. */
export function withGoogleAuth<T>(
  ctx: Parameters<typeof withConnectedAccount>[0],
  port: ConnectedPort,
  ability: ConnectorAbility,
  execute: Parameters<typeof withConnectedAccount<T>>[4]
) {
  return withConnectedAccount(ctx, googleProvider, port, ability, execute);
}

type GatedStack = Awaited<ReturnType<typeof turnStack>>["stack"];

/**
 * The same call for work nobody's turn is running, such as help the agent looks for on its own
 * (`agent/lib/proactive/help.ts`): the market's gated stack, their own grant, renewed the same way.
 */
export function onGoogleAccount<T>(
  input: Omit<Parameters<typeof onConnectedAccount<T>>[0], "provider">
) {
  return onConnectedAccount({ ...input, provider: googleProvider });
}

/** Whether our client can ask the vendor for this ability yet (WA2). A failed look asks. */
async function askable(
  stack: GatedStack,
  provider: ConnectorProvider,
  ability: ConnectorAbility,
  ctl: Ctl
) {
  const waiting: readonly ConnectorAbility[] =
    (await stack
      .connectorFor(provider)
      .unaskable?.(ctl)
      .catch(() => undefined)) ?? [];
  return !waiting.includes(ability);
}

/**
 * Before a tool asks anything (OQ5): whether their connection can do what the question would
 * promise. Undefined when it can, which leaves the call to its own path; otherwise what the model
 * is told instead, where the link that grants it is the turn's one message and nothing was asked
 * or done. v0.31.0 asked first, and the yes then needed a link.
 */
export async function connectionLacks(
  ctx: Pick<ToolContext, "session" | "abortSignal">,
  provider: ConnectorProvider,
  abilities: readonly ConnectorAbility[],
  why: string,
  /** Which of their accounts there, by their name for it, as the call names it. */
  callsIt?: string
): Promise<string | undefined> {
  const userId = connectionOwner(ctx.session.auth);
  if (!userId || abilities.length === 0) return undefined;
  const named = callsIt ?? chosenAccount();
  const account = await readConnectorAccount(userId, provider, named);
  // No account, or not the one named, is the tool's own to explain when it runs; an Outlook the
  // connection service holds that needs connecting again says so first, before anything is asked
  // (OLK8).
  if (!account) {
    return heldOutlookOf(
      userId,
      provider,
      abilities[0] ?? "mail.read",
      named
    ).then(
      () => undefined,
      (cause: unknown) =>
        cause instanceof ConnectionNeededError ? cause.message : undefined
    );
  }
  if (account.status === "lapsed") {
    // The reply carries the line and its fresh link, where it can (GPU14).
    const placed = await lineInReply({
      auth: ctx.session.auth,
      userId,
      provider,
      state: "lapsed",
      account: account.account,
    });
    return new ConnectionNeededError(
      abilities[0] ?? "mail.read",
      "lapsed",
      provider,
      account.account,
      placed
    ).message;
  }
  const missing = abilities.filter(
    (ability) => !account.abilities.includes(ability)
  );
  if (missing.length === 0) return undefined;
  const { stack, ctl } = await turnStack(ctx);
  for (const ability of missing) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two at most, and the first unaskable says it.
    if (!(await askable(stack, provider, ability, ctl(ctx.abortSignal)))) {
      return new ScopeNotAddedError(ability, provider).message;
    }
  }
  // What the call lacks, so a link this turn sends may ask for it (SXSY4-1).
  await noteNeededAbilities(ctx.session.auth, provider, missing);
  return `Their ${accountNames[provider]} connection does not allow ${missing.join(" and ")} yet, which you need to ${why}, so nothing was asked or done. First make every other call their ask needs that changes something there, so the link names each one; then call ${connectCall(provider, missing, account.account)} once, for all of it: its link is this turn's one message and their OK there is their yes, so ask nothing else. Once it is connected, the conversation picks up again: make the same calls again with the same input.`;
}

/** What an Outlook the app-connection service holds can do through the relay (OLK2). */
const relayedAbilities: ReadonlySet<ConnectorAbility> =
  new Set<ConnectorAbility>([
    "mail.read",
    "mail.draft",
    "mail.send",
    "mail.organize",
    "calendar.read",
    "calendar.write",
  ]);

/**
 * Whether an Outlook the app-connection service holds stands in for this provider on a call that
 * names this account (OLK2): Microsoft's alone, on a call that names no account or "primary", and
 * only when they have no Microsoft account of ours in any state (one of ours, a lapsed one
 * included, keeps today's path and words).
 */
async function heldStandsIn(
  userId: string,
  provider: ConnectorProvider,
  named: string | undefined
) {
  if (provider !== "microsoft") return false;
  if (named !== undefined && named !== "primary") return false;
  return (await listConnectorAccounts(userId, provider)).length === 0;
}

/**
 * The account the connection service holds in place of a grant of ours at this provider, by its
 * row's id, where it is what serves their mailbox on this call (OLK2): what a draft saved through
 * it or a style note learnt from it hangs off, so each goes with that account, as it goes with a
 * grant of ours (OLK27). One waiting to be connected again still holds them, as a lapsed grant of
 * ours does. Undefined where a grant of ours serves it, the call names another account, or there
 * is none.
 */
export async function heldConnectionOf(
  userId: string,
  provider: ConnectorProvider
) {
  if (!(await heldStandsIn(userId, provider, chosenAccount()))) {
    return undefined;
  }
  return standingAppAccountId(userId, "outlook");
}

/**
 * Their Outlook connected through the app-connection service, in place of a grant of ours (OLK2):
 * used only for Microsoft's mail and calendar, and only where it stands in (`heldStandsIn`). An
 * active row is used; one that needs connecting again is a lapsed connection, said as ours is;
 * none leaves the call to today's path.
 */
async function heldOutlookOf(
  userId: string,
  provider: ConnectorProvider,
  ability: ConnectorAbility,
  named: string | undefined
): Promise<AppConnectionRow | undefined> {
  if (
    !relayedAbilities.has(ability) ||
    !(await heldStandsIn(userId, provider, named))
  ) {
    return undefined;
  }
  const row = await activeAppAccount(userId, "outlook");
  if (row !== undefined) return row;
  if ((await appStatesOf(userId)).get("outlook") === "reconnect") {
    throw new ConnectionNeededError(ability, "lapsed", provider);
  }
  return undefined;
}

/**
 * One call on an Outlook the app-connection service holds (OLK2, OLK8): no token of ours and
 * nothing to renew. Its access names where the account is held and the hold each relayed request
 * reserves its price and its month's call on, a person's own turn apart from background work. Its
 * sign-in refused is a lapsed connection, marked so; every other refusal is a fixed line.
 */
async function onHeldOutlook<T>(input: {
  readonly userId: string;
  readonly row: AppConnectionRow;
  readonly stack: GatedStack;
  readonly ability: ConnectorAbility;
  readonly ctl: () => Ctl;
  /** Whether a person is waiting on it, read from the session only here (OLK5). */
  readonly asked: () => Promise<boolean>;
  /** A watch's look, which also takes the watches' paced share (OLK29). */
  readonly watch: boolean;
  readonly execute: (
    stack: GatedStack,
    access: ConnectorAccess,
    ctl: Ctl
  ) => Promise<T>;
}): Promise<T> {
  const { row } = input;
  const asked = await input.asked().catch(() => false);
  const hold = relayHold({
    counter: databaseCounter,
    caps: {
      personMonthMicros: appCatalogue.caps.personMonthMicros,
      deploymentMonthMicros: appCatalogue.caps.deploymentMonthMicros,
      callsPerMonth: appCatalogue.relay.callsPerMonth,
      scheduledCallsPerMonth: appCatalogue.relay.scheduledCallsPerMonth,
      watchCallsPerMonth: appCatalogue.relay.watchCallsPerMonth,
      watchCallsAhead: appCatalogue.relay.watchCallsAhead,
    },
    owner: row.ownerRef,
    scheduled: !asked,
    watch: input.watch,
    now: Date.now(),
  });
  const access: ConnectorAccess = {
    accessToken: "",
    provider: "microsoft",
    heldAt: {
      app: "outlook",
      owner: row.ownerRef,
      accountId: row.accountId,
      hold,
    },
  };
  // Its first read after connecting is taken once, and counted for the operators where it failed
  // as not connected or refused (OLK23); a change is no read.
  const reads = readAbilities.includes(input.ability);
  try {
    const done = await input.execute(input.stack, access, input.ctl());
    if (reads) await noteFirstRead(row, "read");
    return done;
  } catch (cause) {
    if (reads) await noteFirstRead(row, firstReadOutcomeOf(cause));
    if (
      isCode(cause, "connector.unauthorized") ||
      isCode(cause, appErrorCodes.reconnect)
    ) {
      await markAppReconnect(input.userId, "outlook").catch(() => undefined);
      throw new ConnectionNeededError(input.ability, "lapsed", "microsoft");
    }
    // A 403 from Outlook is this account's own answer: no link of ours would change it.
    if (isCode(cause, "connector.forbidden")) {
      throw new HeldAccountError(heldOutlookWords.forbidden);
    }
    if (cause instanceof PortError && cause.code.startsWith("apps.")) {
      const change = !readAbilities.includes(input.ability);
      // An answer past the read cap is its own outcome, never their connection refusing: a read
      // asks for less (tally asks again smaller by its code), and a change may have gone through
      // (RLY51).
      throw new HeldAccountError(
        cause.code === appErrorCodes.tooLarge
          ? await tooLargeNote(input.ctl(), "Outlook", change)
          : heldOutlookNote(cause.code, change),
        cause.code
      );
    }
    throw cause;
  }
}

export async function onConnectedAccount<T>(input: {
  readonly userId: string;
  readonly provider: ConnectorProvider;
  readonly stack: GatedStack;
  readonly ability: ConnectorAbility;
  readonly ctl: () => Ctl;
  /** Which of their accounts there, by their name for it. Left out, the one the call named or they prefer. */
  readonly account?: string | undefined;
  /**
   * A person is waiting on it: their own turn, or a job their turn started (`withConnectedAccount`
   * reads it from the session, and only when it is needed). Left out, the call is background work
   * (a brief, a watch, a chaser, a sweep), which an Outlook the connection service holds counts
   * apart (OLK5).
   */
  readonly asked?: (() => Promise<boolean>) | undefined;
  /**
   * A watch's look (a reply or a calendar watch, OLK29): on an Outlook the connection service
   * holds it also takes one of the month's watch calls, at their even pace.
   */
  readonly watch?: boolean | undefined;
  readonly execute: (
    stack: GatedStack,
    access: ConnectorAccess,
    ctl: Ctl
  ) => Promise<T>;
}) {
  const { userId, provider, stack, ability, execute } = input;
  const named = input.account ?? chosenAccount();
  const heldRow = await heldOutlookOf(userId, provider, ability, named);
  if (heldRow !== undefined) {
    return onHeldOutlook({
      userId,
      row: heldRow,
      stack,
      ability,
      ctl: input.ctl,
      asked: input.asked ?? (() => Promise.resolve(false)),
      watch: input.watch === true,
      execute,
    });
  }
  const account = await readConnectorAccount(userId, provider, named);
  if (!account) {
    if (named !== undefined) {
      const theirs = await listConnectorAccounts(userId, provider);
      if (theirs.length > 0) {
        throw new NoSuchAccountError(
          provider,
          named,
          theirs.map(({ account: name }) => name)
        );
      }
    }
    if (!(await askable(stack, provider, ability, input.ctl()))) {
      throw new ScopeNotAddedError(ability, provider);
    }
    throw new ConnectionNeededError(ability, "none", provider);
  }
  if (account.status === "lapsed") {
    throw new ConnectionNeededError(
      ability,
      "lapsed",
      provider,
      account.account
    );
  }
  if (!account.abilities.includes(ability)) {
    if (!(await askable(stack, provider, ability, input.ctl()))) {
      throw new ScopeNotAddedError(ability, provider);
    }
    throw new ConnectionNeededError(ability, "more", provider, account.account);
  }

  const renew = async (force: boolean) => {
    // A read done ahead renews no sign-in and writes nothing (SXS2-S1-6): no lock is taken, no
    // token asked for and no row changed, not even `lapsed`. That read is left to a call of theirs.
    if (input.ctl().trace?.work === readAheadWork) {
      throw new PortError(
        readAheadRenewal,
        "A read done ahead renews no sign-in."
      );
    }
    const renewed = await renewConnectorAccount(
      userId,
      provider,
      async (held) => {
        if (!force && held.accessExpiresAt - renewAheadMs > Date.now()) {
          return undefined;
        }
        if (!held.refreshToken) return "lapsed";
        try {
          return await stack
            .connectorFor(provider)
            .refresh({ refreshToken: held.refreshToken }, input.ctl());
        } catch (cause) {
          if (isCode(cause, "connector.revoked")) return "lapsed";
          throw cause;
        }
      },
      account.account
    );
    if (!renewed || renewed.status === "lapsed") {
      throw new ConnectionNeededError(
        ability,
        "lapsed",
        provider,
        account.account
      );
    }
    return renewed.accessToken;
  };

  let accessToken =
    account.accessExpiresAt - renewAheadMs > Date.now()
      ? account.accessToken
      : await renew(false);
  try {
    return await execute(
      stack,
      { accessToken, provider, accountRef: account.accountRef },
      input.ctl()
    );
  } catch (cause) {
    if (isCode(cause, "connector.forbidden")) {
      if (!(await askable(stack, provider, ability, input.ctl()))) {
        throw new ScopeNotAddedError(ability, provider);
      }
      throw new ConnectionNeededError(
        ability,
        "more",
        provider,
        account.account
      );
    }
    if (!isCode(cause, "connector.unauthorized")) throw cause;
    accessToken = await renew(true);
    return execute(
      stack,
      { accessToken, provider, accountRef: account.accountRef },
      input.ctl()
    );
  }
}
