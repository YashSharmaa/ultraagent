/**
 * Connecting and disconnecting an account a person owns: Google, and since wave 4 Microsoft,
 * Slack and Notion. A turn sends them a one-time link of their own (the model never sees it),
 * the link's button sends them to the vendor with our `state` (and a PKCE challenge where the
 * vendor takes one), and the vendor sends them back to that provider's one fixed address,
 * `GET /connect/<provider>/callback`, which `agent/channels/connect.ts` serves.
 *
 * Disconnecting takes the grant back at the vendor where the vendor lets an app do that,
 * deletes what was kept of it here, and ends any background work that held one of that
 * provider's tools. A deletion of everything does the same for every provider first.
 */
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { appCatalogue } from "@config/settings";
import type {
  ConnectorAbility,
  ConnectorProvider,
} from "@core/ports/connector";
import {
  connectorAbilities,
  connectorProviders,
  credentialKindOf,
  firstAbilitiesOf,
  providerAbilities,
} from "@core/ports/connector";
import {
  disconnectReceiptLines,
  disconnectStores,
  isDisconnectStore,
  receiptCounts,
} from "@core/rights/disconnect";
import type {
  DisconnectReceipt,
  DisconnectStore,
  DisconnectVendorStep,
} from "@core/rights/disconnect";
import {
  freshLinkMessage,
  lastStepLine,
  opensInsideChat,
} from "@core/turn/connect-step";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  accountNameOf,
  accountsNamedAt,
  createConnectAttempt,
  lastLinkAsked,
  listConnectorAccounts,
  readConnectorAccount,
  removeConnectorAccounts,
  renewConnectAttempt,
} from "@db/services/connectors";
import {
  callItemsInStore,
  deleteConnectorCopies,
  grantCopiesOf,
  markSessionsEnded,
} from "@db/services/disconnect";
import { deleteRunTrees, runTreesStillOpen } from "@db/services/erasure";
import {
  finishAppDeletion,
  heldAppDeletions,
  noteHeldAppDeletionRead,
  releaseAppDeletion,
  startAppDeletion,
} from "@db/services/app";
import { appStatesOf } from "@db/services/app-connections";
import { directChatsOf, identitiesOfAccount } from "@db/services/channel-links";
import {
  readConversationTurn,
  recordTurnProgress,
} from "@db/services/messaging";
import { holdOn } from "@db/services/retention";
import { forgetStyleNote } from "@db/services/work";
import { openTasksOfConversation } from "@db/services/tasks";
import { conversations } from "@db/schema/messaging";
import { eq } from "drizzle-orm";
import { forgetWorkspaceOfAccount } from "@agent/lib/compute/snapshot";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { codeButtonFor } from "@agent/lib/messaging/code-button";
import {
  bindWaitingCalls,
  carryWaitingCalls,
  neededOnTurn,
  resumedAccountTag,
  resumedTag,
  waitingLine,
} from "@agent/lib/messaging/grant-answers";
import { auditLater, logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";
import { cancelTasks } from "@agent/lib/orchestration/start";
import { callItemsOutOfStore } from "@agent/lib/teams/calls";
import {
  answerInTurn,
  personFromIdentity,
  personFromTurn,
  tellPerson,
} from "@agent/lib/rights/desk";
import { subjectHash } from "@agent/lib/messaging/subject";
import { channelIdSchema } from "@core/control-plane/types";
import type { ChannelId } from "@core/control-plane/types";
import {
  applicationOrigin,
  publicConnectOrigin,
  publicKeyOrigin,
} from "@shared/environment/origin";
import { connectionOwner, googleProvider } from "./client";
import { readThroughRelay } from "../apps/connection/connect";
import { disconnectApp, forgetApps } from "../apps/connection/disconnect";
import type { AppDisconnect } from "../apps/connection/disconnect";
import { stopMailPushFor } from "../mail-push/watch";
import { dropHeldReadsOf } from "../speculation/drop";

type SessionAuth = SessionContext["session"]["auth"];

/**
 * The one address a provider sends anyone back to. It has to be registered on that provider's
 * client as is: Google's, Microsoft's, Slack's (which takes only https) and Notion's.
 */
export function redirectUriOf(provider: ConnectorProvider) {
  return `${applicationOrigin()}/connect/${provider}/callback`;
}

/** What a tool's name says about whose account it uses. */
const providerTools: Readonly<Record<ConnectorProvider, RegExp>> = {
  // `tally` reads their mail, calendar, contacts and CRM through whichever is connected, so a job
  // holding it is found by each of those providers (OWN2).
  google: /^(?:gmail|calendar|contacts|drive|google-tasks)-|^tally$/u,
  microsoft: /^(?:outlook|teams)-|^tally$/u,
  slack: /^slack-/u,
  notion: /^notion-/u,
  // A CRM's tools serve whichever CRM the person connected, so each holds them all (8G); HubSpot's
  // marketing tools ride on the same grant (B2HSM1).
  hubspot: /^(?:crm|marketing)-|^tally$/u,
  attio: /^crm-|^tally$/u,
  affinity: /^crm-|^tally$/u,
  salesforce: /^crm-|^tally$/u,
  linkedin: /^linkedin-/u,
  granola: /^meeting-notes$/u,
  fathom: /^meeting-notes$/u,
  fireflies: /^meeting-notes$/u,
  linear: /^linear-/u,
  github: /^github-/u,
  // Stripe's payouts reach code only through the bring step and a recipe's run (9B).
  stripe: /^(?:bring_connector_data|recipes-)/u,
};

/** A provider's own tool names, as a pattern a query can test a job's granted tools with. */
function toolPatternOf(provider: ConnectorProvider) {
  return providerTools[provider].source;
}

/**
 * Vendors with no way for an app to give its own access back: Microsoft; Attio and LinkedIn,
 * whose OAuth documents no revoke for an app like ours; and a key, which only its owner can
 * delete where they made it (8G).
 */
const noRevokeAtVendor: ReadonlySet<ConnectorProvider> = new Set([
  "microsoft",
  "attio",
  "affinity",
  "linkedin",
  "granola",
  "fathom",
  "fireflies",
  "linear",
  "github",
  "stripe",
]);

export function isConnectorProvider(value: string): value is ConnectorProvider {
  return connectorProviders.some((provider) => provider === value);
}

/** `{{provider}}` in any of the connect words. */
export function fillProvider(text: string, provider: string) {
  const names = controlPlane.copy.connect.providers;
  return text.replaceAll(
    "{{provider}}",
    isConnectorProvider(provider) ? names[provider] : provider
  );
}

export function whatItAllows(abilities: readonly ConnectorAbility[]) {
  const words = controlPlane.copy.connect.abilities;
  const said = abilities.map((ability) => words[ability]);
  return said.length <= 1
    ? (said[0] ?? "")
    : `${said.slice(0, -1).join(", ")} and ${said.at(-1) ?? ""}`;
}

export type ConnectAnswer =
  | { readonly said: true; readonly note: string }
  | { readonly said: false; readonly note: string };

/**
 * What a turn that runs on an account that just came in never asks that provider for (SXSY4-1):
 * saving files into their store. Acceptance run 15 asked for it after a calendar question,
 * a second consent round nobody needed; a file goes to them in the chat instead.
 */
const neverOnResume: ReadonlySet<ConnectorAbility> = new Set(["files.write"]);

/**
 * Whether this link is one the turn that runs on the account it is for, just come in, may not send
 * (SXSY4-1): a renewal, an ability it never asks for on that turn, or one no tool of that turn found
 * the account lacks. Only that turn and only that account: any other turn, a link for another
 * provider ("connect Outlook and my Google") or for another account of theirs there ("and my work
 * one") goes as before. A turn with no row is no resumed turn; one whose row cannot be read sends
 * nothing, failing closed (no link is made without it either).
 */
async function notOnResumedTurn(
  turn: { readonly turnKey: string },
  link: {
    readonly provider: ConnectorProvider;
    /** Their name for the account the link connects, `primary` where they named none. */
    readonly account: string;
  },
  adding: readonly ConnectorAbility[],
  renew: boolean
) {
  const row = await readConversationTurn(db, turn.turnKey).catch(
    (cause: unknown) => {
      logFailure("resumed turn", cause);
      return "unread" as const;
    }
  );
  if (row === "unread") return true;
  const tags = row?.tags;
  const { provider } = link;
  if (
    tags?.[resumedTag] !== provider ||
    accountNameOf(tags[resumedAccountTag]) !== link.account
  ) {
    return false;
  }
  return (
    renew ||
    adding.some(
      (ability) =>
        neverOnResume.has(ability) || !neededOnTurn(tags, provider, ability)
    )
  );
}

/**
 * Send them a link that connects their account at this provider for these abilities and keeps
 * what they already allowed. A first connection asks for reading, plus whatever the ask in hand
 * needs to write, so one link and one consent cover it (decision RH6); an ability the provider
 * cannot give is refused here, before any link exists. The link goes only where a phone can open
 * it and the provider can send them back to it: a public address that stays the same, so its
 * return can be registered (`publicConnectOrigin`, decisions LK6, OB4 and RH3), which a named
 * tunnel, the droplet edge and a deployment have and a quick tunnel does not. Anywhere else they
 * are told so in fixed words, and nothing is made. Once they finish, the turn that sent the link
 * runs again by itself (`answerLinkCode`, RH5), so nobody waits for a "done".
 */
export async function sendConnectLink(
  auth: SessionAuth,
  requested: readonly ConnectorAbility[],
  provider: ConnectorProvider = googleProvider,
  options: {
    /**
     * Agree again to what they already allow, as Google asks of an app in Testing every 7 days
     * (decision RH10): a fresh link even when nothing new is asked.
     */
    readonly renew?: boolean | undefined;
    /**
     * Which of their accounts at the provider, by their own name for it (WA3): a new name
     * connects another account, and a name they have asks that one for more.
     */
    readonly account?: string | undefined;
  } = {}
): Promise<ConnectAnswer> {
  const turn = turnAttributes(auth);
  const userId = connectionOwner(auth);
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  if (!turn || !userId || !principal) {
    return {
      said: false,
      note: "This only works in a conversation with the person themselves.",
    };
  }
  const offered = providerAbilities[provider];
  // A write of a kind brings the read of that kind where the provider has it, so saving a Sheet
  // also lets it be read back and named in a question (files.write, files.read; WA1).
  const withItsRead = (ability: ConnectorAbility) => {
    const read = connectorAbilities.find(
      (candidate) =>
        candidate === `${ability.split(".")[0] ?? ""}.read` &&
        offered.includes(candidate)
    );
    return read === undefined || read === ability ? [ability] : [ability, read];
  };
  const wanted = [...new Set(requested.flatMap(withItsRead))];
  const unsupported = wanted.filter((ability) => !offered.includes(ability));
  const account = controlPlane.copy.connect.providers[provider];
  if (unsupported.length > 0) {
    return {
      said: false,
      note: `A ${account} account cannot allow ${unsupported.join(", ")}. Nothing was sent. Tell them what it can do instead, or which account could.`,
    };
  }
  // Never a link that asks the vendor for a scope our client does not have yet (WA2).
  const waiting: readonly ConnectorAbility[] =
    (await productionComposition
      .stackFor(turn.market)
      .connectorFor(provider)
      .unaskable?.({
        market: turn.market,
        signal: AbortSignal.timeout(5000),
        correlationHash: turn.subjectHash,
      })
      .catch(() => undefined)) ?? [];
  const notYet = wanted.filter((ability) => waiting.includes(ability));
  if (notYet.length > 0) {
    return {
      said: false,
      note: `${account} cannot be asked for ${notYet.join(", ")} yet: the founders have not added that permission to our ${account} app, and they add it themselves. No link was sent. Tell them in one line, and offer what works now instead.`,
    };
  }
  const person = personFromTurn(turn, principal);
  const name =
    options.account === undefined ? undefined : accountNameOf(options.account);
  const held = await readConnectorAccount(userId, provider, name).catch(
    () => undefined
  );
  // The account this link connects: the one named, else the one they have, else the first.
  const linked = name ?? held?.account;
  const accountShown =
    linked === undefined || linked === "primary"
      ? account
      : `${account} (${linked})`;
  // A renewal asks again for everything they allowed, lapsed or not, as a first link does.
  const kept = held?.abilities ?? [];
  const already =
    options.renew === true ? [] : held?.status === "active" ? kept : [];
  const renewing = options.renew === true ? kept : [];
  // "Send the link again" (PW10): the model asks for nothing new, and on an account that already
  // reads that was "already allows that" with no link, so the first ask for it sent nothing and
  // only a second, naming the ability, did. A link of theirs from the last few minutes that asked
  // for more than they allow is asked for again, as it was.
  const askedAgain =
    options.renew !== true &&
    already.length > 0 &&
    wanted.every((ability) => already.includes(ability))
      ? (
          await lastLinkAsked({
            userId,
            provider,
            account: linked,
            now: Date.now(),
          }).catch(() => [])
        ).filter(
          (ability) =>
            offered.includes(ability) &&
            !waiting.includes(ability) &&
            !already.includes(ability)
        )
      : [];
  if (askedAgain.length > 0) wanted.push(...askedAgain);
  const adding = wanted.filter((ability) => !already.includes(ability));
  const first = firstAbilitiesOf(provider);
  const asked = connectorAbilities.filter(
    (ability) =>
      already.includes(ability) ||
      renewing.includes(ability) ||
      wanted.includes(ability) ||
      (already.length === 0 && first.includes(ability))
  );
  if (already.length > 0 && adding.length === 0) {
    return {
      said: false,
      note: `Their ${account} account already allows that. Go ahead with what they asked.`,
    };
  }
  // The turn that runs on this account, just come in, asks it for nothing more than a tool of that
  // turn found it lacks, and never for files.write, nor a renewal (SXSY4-1).
  if (
    await notOnResumedTurn(
      turn,
      { provider, account: accountNameOf(linked) },
      adding,
      options.renew === true
    )
  ) {
    const prompts = await turnPrompts(turn);
    return { said: false, note: prompts.text("note/connect.resumed").text };
  }
  // A key is typed on a page of ours, so its link goes only where our own TLS ends (IV3).
  const byKey = credentialKindOf[provider] === "key";
  const origin = byKey ? publicKeyOrigin() : publicConnectOrigin();
  if (origin === undefined) {
    const landed = await answerInTurn(
      turn,
      person,
      `connect-${provider}`,
      fillProvider(
        fillName(
          controlPlane,
          byKey
            ? controlPlane.copy.connect.keyNoAddress
            : controlPlane.copy.connect.noAddress
        ),
        provider
      )
    );
    return landed
      ? {
          said: true,
          note: `They have been told, in fixed words, that connecting ${account} needs a fixed web address, which this deployment does not have right now. No link was made. Add nothing.`,
        }
      : {
          said: false,
          note: "That did not reach them, and they will be told it went wrong. Add nothing about it.",
        };
  }
  const { token, minutes } = await createConnectAttempt({
    userId,
    provider,
    account: linked,
    subjectHash: turn.subjectHash,
    market: turn.market,
    abilities: asked,
    now: Date.now(),
  });
  const copy = controlPlane.copy.connect;
  const url = `${origin}/connect/link/${token}`;
  // What waits for this permission, named in the link, so their OK is its yes (MZ1): only what this
  // link's provider, abilities and account grant (MX2).
  const grant = { provider, abilities: asked, account: name };
  // A link sent again names what the last one named, and binds it to this one (PW5).
  await carryWaitingCalls(turn, grant);
  const waits = waitingLine(turn.turnKey, grant);
  /** The link's one message, and once it reached them what it named is bound to it (MX2). */
  const sayLink = async (words: string): Promise<ConnectAnswer> => {
    const landed = await answerInTurn(
      turn,
      person,
      `connect-${provider}`,
      words
    );
    if (landed) {
      await bindWaitingCalls(
        turn.turnKey,
        `${turn.turnKey}:reply:rights-connect-${provider}`,
        grant,
        turn.conversationId
      );
    }
    return landed
      ? {
          said: true,
          note: `The link is with them, in their chat. You never see it. Add nothing. When they finish connecting, this conversation picks up again by itself with a note saying so, and you do what they asked then.${waits === undefined ? "" : " The link named what you will do then, so call those tools again with the same input, and their OK there is their yes."}`,
        }
      : {
          said: false,
          note: "That did not reach them, and they will be told it went wrong. Add nothing about it.",
        };
  };
  // A link sent again (PW10) is the fresh link "it's not working" gets with no model (OIB3): the
  // same words, the tip to open it where they are signed in and the last step, so the two ways a
  // link goes again are one message of one kind (decision V333-2).
  if (askedAgain.length > 0) {
    const again = await linkAgainWords({
      userId,
      provider,
      name: accountShown,
      url,
      minutes,
      channel: turn.channel,
    });
    return sayLink(
      [again, waits].filter((part) => part !== undefined).join("\n")
    );
  }
  const text = fillName(
    controlPlane,
    already.length > 0 ? copy.sentMore : copy.sent
  )
    .replaceAll("{{url}}", url)
    .replaceAll("{{minutes}}", String(minutes))
    .replaceAll("{{what}}", whatItAllows(already.length > 0 ? adding : asked));
  // The whole path in one line, so nobody stops at signing in (decision CK1); the button only where
  // the code page will show it, by the page's own condition (CK12).
  const lastStep = lastStepLine(copy, {
    button: await codeButtonFor(userId),
    byKey,
    // What to tap where links open inside the chat, for a sign-in (OIB4).
    insideChat: opensInsideChat(turn.channel) ? account : undefined,
  });
  const said = [
    `${text.replaceAll("{{provider}}", accountShown)}\n${lastStep}`,
    waits,
  ]
    .filter((part) => part !== undefined)
    .join("\n");
  // Google's unverified screen, said with what to tap on it (the founders' answer (g)).
  return sayLink(
    provider === "notion"
      ? `${said}\n${copy.notionPages}`
      : provider === "google"
        ? `${said}\n${fillName(controlPlane, copy.googleUnverified)}`
        : said
  );
}

/**
 * The words of a link sent again, whichever way it goes (decision V333-2): typed trouble with no
 * model (OIB3), or the model's resend of the last link (PW10). The link and its minutes, the tip to
 * open it in Chrome or Safari where they are signed in (what to tap inside the chat, OIB4), the
 * last step (CK1, CK12), and who runs Notion's pages or what Google's unverified screen asks (OB-4).
 */
async function linkAgainWords(input: {
  readonly userId: string;
  readonly provider: ConnectorProvider;
  readonly name: string;
  readonly url: string;
  readonly minutes: number;
  readonly channel: ChannelId;
}) {
  const copy = controlPlane.copy.connect;
  return freshLinkMessage(copy, {
    name: input.name,
    url: input.url,
    minutes: input.minutes,
    button: await codeButtonFor(input.userId),
    byKey: credentialKindOf[input.provider] === "key",
    insideChat: opensInsideChat(input.channel),
    // Google's unverified screen is said with every link to it, a fresh one included (OB-4).
    service:
      input.provider === "notion"
        ? copy.notionPages
        : input.provider === "google"
          ? fillName(controlPlane, copy.googleUnverified)
          : undefined,
  });
}

/** Where a provider's link opens: our connect address, or for a key our own TLS alone (IV3). */
function linkOriginOf(provider: ConnectorProvider) {
  return credentialKindOf[provider] === "key"
    ? publicKeyOrigin()
    : publicConnectOrigin();
}

/**
 * The address a link of this provider's opens on, as the page that link shows rebuilds it for the
 * Copy button of a browser inside another app (OIB1). Undefined with no address.
 */
export function connectLinkAddressOf(
  provider: ConnectorProvider,
  token: string
) {
  const origin = linkOriginOf(provider);
  return origin === undefined ? undefined : `${origin}/connect/link/${token}`;
}

/**
 * A fresh link, for "it's not working" or "send the link again" while a link of theirs is open or
 * just ended (decision OIB3), as the words of the turn's one message: the same person, provider,
 * account and abilities as their newest link there, a new token and its own 10 minutes, with the
 * tip to open it where they are signed in. Only where the market may connect it and its address
 * exists; undefined otherwise, and the turn goes on as before (fails closed). It goes only to
 * their own chat, so the binding is the first link's: whatever its sign-in holds waits for the
 * code from that chat (FX15).
 */
export async function freshConnectLink(input: {
  readonly userId: string;
  readonly provider: ConnectorProvider;
  readonly channel: ChannelId;
  readonly connectable: () => Promise<boolean>;
}) {
  if (linkOriginOf(input.provider) === undefined) return undefined;
  if (!(await input.connectable().catch(() => false))) return undefined;
  const renewed = await renewConnectAttempt({
    userId: input.userId,
    provider: input.provider,
    now: Date.now(),
  });
  if (renewed === undefined) return undefined;
  const url = connectLinkAddressOf(input.provider, renewed.token);
  if (url === undefined) return undefined;
  return linkAgainWords({
    userId: input.userId,
    provider: input.provider,
    name: controlPlane.copy.connect.providers[input.provider],
    url,
    minutes: renewed.minutes,
    channel: input.channel,
  });
}

/**
 * A link that renews one account of theirs for everything it already allows (GPU15), as
 * `sendConnectLink`'s renewal makes one, sent by nobody: the reconnect line in a reply carries it.
 * Only where a phone can open it and Google can send them back (`publicConnectOrigin`); undefined
 * otherwise, and no line goes (fails closed).
 */
export async function renewLinkFor(input: {
  readonly userId: string;
  readonly provider: ConnectorProvider;
  /** Their own name for the account there (WA3). */
  readonly account: string;
  /** Everything the account allows now, as its row holds it. */
  readonly abilities: readonly string[];
  readonly subjectHash: string;
  readonly market: string;
}) {
  const origin = linkOriginOf(input.provider);
  if (origin === undefined) return undefined;
  const { token, minutes } = await createConnectAttempt({
    userId: input.userId,
    provider: input.provider,
    account: input.account,
    subjectHash: input.subjectHash,
    market: input.market,
    abilities: connectorAbilities.filter((ability) =>
      input.abilities.includes(ability)
    ),
    now: Date.now(),
  });
  return { url: `${origin}/connect/link/${token}`, minutes };
}

/**
 * Background work of theirs that holds a tool of a provider being disconnected ends, because
 * what it could read is going. Anything else they started goes on.
 */
async function endConnectedWork(
  userId: string,
  providers: readonly ConnectorProvider[]
) {
  const threads = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.userId, userId));
  const open = (
    await Promise.all(threads.map(({ id }) => openTasksOfConversation(db, id)))
  ).flat();
  const holding = open
    .filter((task) =>
      task.grantedTools.some((tool) =>
        providers.some((provider) => providerTools[provider].test(tool))
      )
    )
    .map((task) => task.id);
  if (holding.length > 0) await cancelTasks(undefined, holding, "stopped");
  return holding.length;
}

/** What a disconnect reached beyond the grant, by store (`core/rights/disconnect.ts`). */
type Reached = Readonly<Partial<Record<DisconnectStore, number>>>;

/** The stores `deleteConnectorCopies` takes by provider alone, with no account of their own. */
const copyStoresOfProvider = [
  "inbox_cards",
  "filed_mail",
  "watches",
  "deal_flow",
  "portfolio_chases",
  "offered_trips",
  "followed_orders",
  "team_items",
  "work",
  "routine_runs",
] as const satisfies readonly DisconnectStore[];

/**
 * Every copy of what came from these providers, once their grants are gone (decision RR12): our
 * copies of its drafts and its style note, which went with the grant's rows, then what was filed,
 * the cards, watches, runs and chases built on it, a trip offered from its mail, and the work that
 * held its tools with what it read and found, whose finished sessions' framework rows go too.
 * Never throws: a store it could not finish is named, so the receipt cannot read as whole.
 */
async function deleteCopiesOf(input: {
  readonly userId: string;
  readonly providers: readonly ConnectorProvider[];
  readonly before: ReadonlyMap<
    ConnectorProvider,
    { drafts: number; styleNotes: number }
  >;
  /** The account stays connected: its grant and its store's own files stay (finding 30). */
  readonly keepGrant?: boolean | undefined;
  /** Only what was made at or before this time: a hold's release, the request's (S2). */
  readonly madeBy?: Date | undefined;
}) {
  const reached: Partial<Record<DisconnectStore, number>> = {};
  const incomplete = new Set<DisconnectStore>();
  const add = (store: DisconnectStore, count: number | undefined) => {
    if (count !== undefined && count > 0) {
      reached[store] = (reached[store] ?? 0) + count;
    }
  };
  const sessions: string[] = [];
  for (const provider of input.providers) {
    const before = input.before.get(provider);
    // oxlint-disable-next-line eslint/no-await-in-loop -- One provider at a time, a handful at most.
    const after = await grantCopiesOf(db, {
      userId: input.userId,
      provider,
    }).catch(() => undefined);
    if (before && after) {
      add("drafts", before.drafts - after.drafts);
      add("style_note", before.styleNotes - after.styleNotes);
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const copies = await deleteConnectorCopies(db, {
      userId: input.userId,
      provider,
      toolPattern: toolPatternOf(provider),
      keepGrant: input.keepGrant,
      madeBy: input.madeBy,
    }).catch((cause: unknown) => {
      logFailure("connector copies", cause);
      return undefined;
    });
    if (!copies) {
      // One transaction, so a failure leaves every store it covers as it was.
      for (const store of [
        ...(input.keepGrant === true
          ? (["drafts"] as const)
          : (["grant"] as const)),
        ...copyStoresOfProvider,
      ] as const) {
        incomplete.add(store);
      }
      continue;
    }
    const { workerSessions, ...counted } = copies;
    for (const [store, count] of Object.entries(counted)) {
      if (isDisconnectStore(store)) add(store, count);
    }
    sessions.push(...workerSessions);
  }
  // A finished job's own session read it too. One still winding down goes by the schedule.
  const finished: string[] = [];
  for (const session of sessions) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A few finished jobs at most.
    if ((await runTreesStillOpen(db, [session]).catch(() => 1)) === 0) {
      finished.push(session);
    }
  }
  await deleteRunTrees(db, finished).catch((cause: unknown) => {
    logFailure("connector work sessions", cause);
    incomplete.add("work");
  });
  return { reached: reached satisfies Reached, incomplete: [...incomplete] };
}

/**
 * What was kept of one account that stays connected, deleted (CX30, finding 30): its cards, its
 * filed mail and their watches, deal flow and chases built on it, orders followed from its mail,
 * our copies of its drafts, and work that held its tools. The grant, a held grant, and its own
 * files a team lists stay with the connection. The caller reads the hold first.
 */
export async function deleteImportedCopies(
  userId: string,
  provider: ConnectorProvider
) {
  return deleteCopiesOf({
    userId,
    providers: [provider],
    before: new Map(),
    keepGrant: true,
  });
}

/** The providers whose calendars and mailboxes the held-read store keeps reads of (SXS2-S1-1). */
const heldReadProviders: ReadonlySet<ConnectorProvider> = new Set([
  "google",
  "microsoft",
]);

/**
 * Take the grant back at the vendor and delete what was kept of it, for one provider or, left
 * out, every one. The rows go first, so a revoke that fails leaves a grant at the vendor that
 * nothing here can use, and the ledger says so. Every copy of what came from it goes next, unless
 * a legal hold keeps it, when only access ends (decision RR12). Never throws: a deletion of
 * everything calls this and has to go on.
 */
export async function disconnectAccounts(input: {
  readonly userId: string;
  readonly subjectHash: string | undefined;
  readonly reason: "asked" | "erased";
  readonly provider?: ConnectorProvider | undefined;
  /** One of their accounts at that provider, by their name for it (WA3). Left out, every one. */
  readonly account?: string | undefined;
}) {
  const providers = input.provider ? [input.provider] : connectorProviders;
  const before = new Map<
    ConnectorProvider,
    { drafts: number; styleNotes: number }
  >();
  for (const provider of providers) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One provider at a time, a handful at most.
    const counted = await grantCopiesOf(db, {
      userId: input.userId,
      provider,
    }).catch(() => undefined);
    if (counted) before.set(provider, counted);
  }
  // A legal hold on any chat of theirs keeps the copies (RR12, finding 62). A read that fails
  // keeps them too, so nothing goes that a hold might have kept, but it is no hold: it is said
  // as unfinished, and the sweep deletes them once a read says no hold covers them (finding 120).
  const hold = await holdOn(db, {
    subjectHash: input.subjectHash,
    userId: input.userId,
  });
  // One account of several at a provider, by their name for it (WA3): only its access goes (SAF43).
  // The copies kept from that provider (call items in a team's Drive, cards, filed mail, watches,
  // trips, team items, a code project, the work that held its tools) carry no account of their
  // own, so they cannot be told apart, and deleting them would take another account's that stays
  // connected. They stay until the last account there goes (no chat path deletes them while one
  // stays, so neither the question nor the receipt promises one), and the receipt says so (`disconnectOthersKeep`). A count that cannot be read deletes nothing
  // provider-wide either (an unreadable record never deletes), and is said as not finished.
  const others =
    input.provider === undefined || input.account === undefined
      ? ("none" as const)
      : await accountsNamedAt(input.userId, input.provider, input.account).then(
          ({ held, named }) =>
            // A name that matches none of their accounts takes none of them, so the one there stays
            // connected too and nothing kept from it may go (SAF43, the cold check): before, "work"
            // said of their only account, kept as "primary", removed nothing and deleted its copies.
            // Matched as the removal picks it, so "primary" said when only a further account is
            // left ("work", after the first went) is no match either (SAF56).
            held > 1 || (held === 1 && !named)
              ? ("stay" as const)
              : ("none" as const),
          (cause: unknown) => {
            logFailure("connector copies", cause);
            return "unread" as const;
          }
        );
  const oneOfSeveral = others !== "none";
  const keep = hold !== "free" || oneOfSeveral;
  // Call digests and tracker rows they put in a team's Drive are trashed there while the grant
  // still opens it; what could not be reached is named, never counted as deleted (finding 130).
  // Every account going (erase, or "disconnect everything") takes their other apps too: each
  // deleted at the connection service under every owner id of theirs, and a row of ours goes only
  // once the service has answered (the apps round). Nobody who never connected one is named there.
  const apps =
    input.provider === undefined
      ? await forgetApps({
          userId: input.userId,
          subjectHash: input.subjectHash,
          reason: input.reason,
        }).catch((cause: unknown) => {
          logFailure("apps forget", cause);
          return { accounts: 0, failed: 1 };
        })
      : { accounts: 0, failed: 0 };
  const callItemsKept =
    keep || !providers.includes(googleProvider)
      ? 0
      : await callItemsOutOfTheirDrive(input.userId);
  // Their inbox's push ends at Google while the grant still opens it, before the rows go (GPU7). An
  // erasure ends here too. Best effort: never throws, and the rows going ends it here either way.
  if (providers.includes(googleProvider)) {
    await stopMailPushFor({
      userId: input.userId,
      account: input.provider === undefined ? undefined : input.account,
    });
  }
  // What a turn of theirs kept of a calendar or a mailbox goes with the account (SXS2-S1-1). An
  // erasure drops every kind itself, under every hash of theirs, once this is done (A2A2).
  if (
    input.reason === "asked" &&
    providers.some((provider) => heldReadProviders.has(provider))
  ) {
    await dropHeldReadsOf({
      userId: input.userId,
      known: [input.subjectHash],
      why: "disconnect",
      only: ["calendar", "mail"],
    });
  }
  const removed = await removeConnectorAccounts(
    input.userId,
    input.provider,
    input.provider === undefined ? undefined : input.account
  ).catch((cause: unknown) => {
    logFailure("connector remove", cause);
    return undefined;
  });
  if (removed === undefined) {
    return {
      removed: 0,
      revoked: 0,
      failed: 1,
      failedProviders: [],
      held: hold === "held",
      holdUnread: hold === "unread",
      reached: {} satisfies Reached,
      incomplete: ["grant"] satisfies DisconnectStore[],
      apps,
    };
  }
  let revoked = 0;
  let failed = 0;
  const failedProviders = new Set<ConnectorProvider>();
  for (const account of removed) {
    if (!isConnectorProvider(account.provider)) continue;
    const atVendor =
      !noRevokeAtVendor.has(account.provider) &&
      credentialKindOf[account.provider] !== "key";
    // A grant whose key could not be opened was never taken back at the vendor (a2d's contract),
    // unless it had lapsed: the vendor refused it already, so nothing stands there (A2G1).
    if (!account.token && (!atVendor || account.lapsed)) continue;
    let thisFailed = !account.token;
    if (account.token) {
      const ctl = {
        market: account.market,
        signal: AbortSignal.timeout(10_000),
        correlationHash: input.subjectHash,
      };
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One account per provider, a handful at most.
        await productionComposition
          .stackFor(account.market, { asDeployment: true })
          .connectorFor(account.provider)
          .revoke({ token: account.token }, ctl);
        revoked += 1;
      } catch (cause) {
        // `connector.revoke_failed`, or anything else: the grant may still stand at the vendor.
        thisFailed = true;
        logFailure("connector revoke", cause);
      }
    }
    if (thisFailed) {
      failed += 1;
      failedProviders.add(account.provider);
    }
    auditLater({
      type: "connector.disconnected",
      actor: { kind: input.reason === "asked" ? "user" : "system" },
      subject: input.subjectHash,
      market: account.market,
      target: { kind: "connector", id: account.provider },
      reasonCode: input.reason === "asked" ? "asked" : "erased",
      // This account's own outcome (finding 213).
      decision: noRevokeAtVendor.has(account.provider)
        ? "not_at_vendor"
        : thisFailed
          ? "revoke_failed"
          : "revoked",
    });
  }
  // Work that holds the provider's tools goes on with the account that stays (SAF43).
  const ended = oneOfSeveral
    ? 0
    : await endConnectedWork(input.userId, providers).catch(
        (cause: unknown) => {
          logFailure("connector work end", cause);
          return 0;
        }
      );
  // A code project that took this account's data in ends with it, and nothing else of their
  // workspace does (HX167); under a legal hold its machines still end and its copies stay.
  const workspace = { machines: 0, files: 0, projects: 0 };
  // A machine that would not end, files left, or a workspace that could not be read: named, so
  // the receipt never reads as whole (finding 39).
  let workspaceLeft = false;
  // A code project is marked by its provider alone (`c-google`), so one account of several keeps it.
  for (const account of oneOfSeveral ? [] : removed) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One account per provider, a handful at most.
    const reached = await forgetWorkspaceOfAccount({
      userId: input.userId,
      market: account.market,
      account: account.provider,
      held: keep,
    });
    if (reached === undefined || reached.incomplete.length > 0) {
      workspaceLeft = true;
    }
    workspace.machines += reached?.machines ?? 0;
    workspace.files += reached?.files ?? 0;
    workspace.projects += reached?.projects ?? 0;
  }
  // Under a legal hold the copies stay as they are, and only access ended (RR12).
  const copies = keep
    ? { reached: {} satisfies Reached, incomplete: [] }
    : await deleteCopiesOf({ userId: input.userId, providers, before });
  const reached: Partial<Record<DisconnectStore, number>> = {
    ...copies.reached,
  };
  reached.grant = removed.length + (copies.reached.grant ?? 0);
  if (workspace.projects > 0) reached.code_projects = workspace.projects;
  if (ended > 0) reached.work = Math.max(reached.work ?? 0, ended);
  const incomplete: DisconnectStore[] = [...copies.incomplete];
  // Whether others stay could not be read: nothing provider-wide went, and that is not done.
  if (others === "unread") {
    for (const store of copyStoresOfProvider) {
      if (!incomplete.includes(store)) incomplete.push(store);
    }
  }
  if (callItemsKept > 0 && !incomplete.includes("team_items")) {
    incomplete.push("team_items");
  }
  if (workspaceLeft) incomplete.push("code_projects");
  return {
    removed: removed.length,
    revoked,
    failed,
    /** Each provider whose grant may still stand at the vendor, for a receipt to name. */
    failedProviders: [...failedProviders],
    workspace,
    held: hold === "held",
    holdUnread: hold === "unread",
    reached: reached satisfies Reached,
    incomplete,
    /** Their other apps at the connection service: how many went, and owner ids not answered for. */
    apps,
    /**
     * Another account at this provider stays connected, so only this one's access went and what
     * was kept from the provider stays until the last one goes (SAF43).
     */
    keptForOthers: others === "stay" && hold === "free",
  };
}

/**
 * What a legal hold kept of an account, deleted once no hold covers the person, or once a hold
 * that could not be read can be (finding 120): "It's deleted when the hold ends." A few a sweep,
 * the ones read longest ago first; one still held, or not readable yet, goes to the back and waits
 * for the next. The app's row then reads as deleted here, with any store this could not finish,
 * and a disconnect's sessions are owed their end.
 *
 * It takes what the deletion would have taken on the day it was asked, and nothing made since
 * (S2): every store by its own creation time against the request's (`requestedAt`), so an account
 * connected again meanwhile keeps what it made. A row the code before 0071 wrote as held, which
 * may have meant only that its hold could not be read, is taken for a hold and bounded the same.
 * They are told, in their own chat, with the receipt a deletion gives.
 */
export async function deleteReleasedCopies(limit = 10) {
  const rows = await heldAppDeletions(db, limit);
  let deleted = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One person at a time, a few a sweep. */
  for (const row of rows) {
    if (!isConnectorProvider(row.provider)) continue;
    const hold = await holdOn(db, {
      subjectHash: row.subjectHash,
      userId: row.userId,
    });
    if (hold !== "free") {
      await noteHeldAppDeletionRead(db, row.id, new Date()).catch(
        (cause: unknown) => {
          logFailure("held copies", cause);
        }
      );
      continue;
    }
    try {
      const imported = row.scope === "imported";
      const madeBy = row.requestedAt;
      const notes = imported
        ? await forgetStyleNote(row.userId, row.provider, false, madeBy)
        : 0;
      const copies = await deleteCopiesOf({
        userId: row.userId,
        providers: [row.provider],
        before: new Map(),
        keepGrant: imported,
        madeBy,
      });
      const workspace = await forgetWorkspaceOfAccount({
        userId: row.userId,
        market: row.market,
        account: row.provider,
        held: false,
        madeBy,
      });
      const incomplete: DisconnectStore[] = [...copies.incomplete];
      if (workspace === undefined || workspace.incomplete.length > 0) {
        incomplete.push("code_projects");
      }
      const projects = workspace?.projects ?? 0;
      await releaseAppDeletion(db, {
        id: row.id,
        scope: row.scope,
        deletedHereAt: new Date(),
        counts: {
          ...row.counts,
          ...copies.reached,
          ...receiptCounts({ deleted: [], incomplete }),
          ...(imported ? { styleNotes: notes } : undefined),
          ...(projects > 0 ? { code_projects: projects } : undefined),
        },
      });
      auditLater({
        type: "connector.data_deleted",
        actor: { kind: "system" },
        subject: row.subjectHash,
        market: row.market,
        target: { kind: "connector", id: row.provider },
        reasonCode: "hold_released",
        itemCount: Object.values(copies.reached).reduce(
          (sum, count) => sum + count,
          notes
        ),
      });
      deleted += 1;
      const reached: Partial<Record<DisconnectStore, number>> = {
        ...copies.reached,
      };
      if (notes > 0) reached.style_note = notes;
      if (projects > 0) reached.code_projects = projects;
      // A disconnect's sessions there when it was asked end next, by this same sweep.
      if (!imported) reached.sessions = 1;
      // A message the channel did not take (a closed window, a block) is on the record as not
      // told: the copies are gone either way, and the receipt stays on the row (B2V3).
      const landed = await tellHoldReleased({
        row,
        provider: row.provider,
        reached,
        incomplete,
      }).catch((cause: unknown) => {
        logFailure("held copies told", cause);
        return true;
      });
      if (!landed) {
        logFailure("held copies told", `not delivered: ${row.id}`);
      }
    } catch (failure) {
      logFailure("held copies", failure);
      // One that broke partway goes to the back too, or ten such rows would hold the line (B2V4).
      await noteHeldAppDeletionRead(db, row.id, new Date()).catch(
        (cause: unknown) => {
          logFailure("held copies", cause);
        }
      );
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return deleted;
}

/**
 * The receipt of a hold's release, in their own chat, as a disconnect's receipt reads (S2): the
 * hold has ended, then what went by store and count, what could not be finished, what stays, and
 * what is out of reach. The chat is the one on the channel the deletion was asked from, by its
 * subject, else their first direct chat. Says whether it reached them; nobody to tell is logged.
 */
async function tellHoldReleased(input: {
  readonly row: {
    readonly id: string;
    readonly userId: string;
    readonly subjectHash: string;
    readonly market: string;
    /** `unread`: kept because the hold could not be read, so no hold is said to have ended. */
    readonly held: "yes" | "no" | "unread";
  };
  readonly provider: ConnectorProvider;
  readonly reached: Readonly<Partial<Record<DisconnectStore, number>>>;
  readonly incomplete: readonly DisconnectStore[];
}) {
  const { row } = input;
  const [chats, identities] = await Promise.all([
    directChatsOf(db, row.userId),
    identitiesOfAccount(db, row.userId),
  ]);
  const asked = identities.find(
    (identity) =>
      subjectHash(identity.channel, identity.externalId) === row.subjectHash
  );
  const chat =
    chats.find((candidate) => candidate.channel === asked?.channel) ?? chats[0];
  const identity = identities.find(
    (candidate) => candidate.channel === chat?.channel
  );
  const channel = channelIdSchema.safeParse(chat?.channel);
  if (!chat || !identity || !channel.success) {
    logFailure("held copies told", "no chat of theirs to tell");
    return false;
  }
  const person = personFromIdentity({
    userId: row.userId,
    channel: channel.data,
    senderId: identity.externalId,
    market: chat.market,
    conversation: {
      channel: channel.data,
      conversationId: chat.providerConversationId,
      deliveryHint: chat.deliveryHint ?? undefined,
    },
  });
  const receipt: DisconnectReceipt = {
    provider: controlPlane.copy.connect.providers[input.provider],
    connected: false,
    deleted: disconnectStores.flatMap((store) => {
      const count = input.reached[store] ?? 0;
      return count > 0 ? [{ store, count }] : [];
    }),
    vendor: "none",
    held: false,
    incomplete: input.incomplete,
  };
  const lines = disconnectReceiptLines({
    copy: controlPlane.copy.rights,
    receipt,
    vendorLine: fillProvider(
      row.held === "unread"
        ? controlPlane.copy.rights.disconnectHoldCheckedNow
        : controlPlane.copy.rights.disconnectHoldReleased,
      input.provider
    ),
  });
  const told = await tellPerson(
    person,
    `hold-released:${row.id}`,
    fillName(controlPlane, lines.join("\n"))
  );
  return told.landed;
}

/**
 * Their call digests and tracker rows in a team's Drive, trashed and cleared there before the
 * grant that reaches them goes (finding 130). How many could not be: a store that cannot be read
 * counts as none reached.
 */
async function callItemsOutOfTheirDrive(userId: string) {
  const items = await callItemsInStore(db, {
    userId,
    store: googleProvider,
  }).catch((cause: unknown) => {
    logFailure("disconnect call items", cause);
    return undefined;
  });
  if (items === undefined) return 1;
  let kept = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One team's market at a time, a handful at most. */
  for (const market of new Set(items.map((item) => item.market))) {
    const out = await callItemsOutOfStore({
      userId,
      market,
      items: items
        .filter((item) => item.market === market)
        .map(({ kind, ref }) => ({ kind, ref, userId })),
    });
    kept += out.kept.length;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return kept;
}

/** What happened at the vendor, as the receipt and the app's deletion row say it. */
function vendorStepOf(
  provider: ConnectorProvider,
  outcome: {
    readonly removed: number;
    readonly revoked: number;
    readonly failed: number;
  }
): DisconnectVendorStep {
  if (outcome.removed === 0 || credentialKindOf[provider] === "key") {
    return "none";
  }
  if (noRevokeAtVendor.has(provider)) return "not_at_vendor";
  // Revoked only where the vendor said so: a grant that could not be opened, or a vendor that did
  // not answer, is theirs to check at the vendor.
  return outcome.revoked > 0 && outcome.failed === 0 ? "revoked" : "failed";
}

/** Of two steps at the vendor, the one the person must act on: failed, then here alone. */
function worseStep(
  a: DisconnectVendorStep,
  b: DisconnectVendorStep
): DisconnectVendorStep {
  for (const step of ["failed", "not_at_vendor"] as const) {
    if (a === step || b === step) return step;
  }
  return a === "revoked" ? b : a;
}

/** An app the connection service held, as the receipt's step at the vendor (OLK2). */
function heldStepOf(
  gone: Exclude<AppDisconnect, { readonly outcome: "none" }>
): DisconnectVendorStep {
  if (gone.outcome === "pending") return "failed";
  return gone.revoke === "revoked"
    ? "revoked"
    : gone.revoke === "unsupported"
      ? "not_at_vendor"
      : "failed";
}

/**
 * The apps the connection service stands in for this provider with while ours cannot be used
 * (CMB10): Outlook and Teams for Microsoft, as `appCatalogue.ownAppsAtInternal` names them.
 */
function standInsOf(provider: ConnectorProvider) {
  return Object.entries(appCatalogue.ownAppsAtInternal).flatMap(([app, ours]) =>
    ours === provider ? [app] : []
  );
}

/**
 * Their accounts the connection service holds in place of a grant of ours at this provider (CMB10,
 * OLK14): every stand-in app of it (Outlook and Teams for Microsoft), or the ones the account page
 * named, each deleted at the service as the account page deletes an app. Only when the disconnect
 * covers them: no account named, or "primary" (how a held one is listed), and no account of ours
 * at that provider left once it is done, since one would serve in their place. Asked before our
 * own grants go, so none of them can start serving in between. What the service answered for each
 * one there was; undefined where there were none.
 */
async function standInsGone(input: {
  readonly userId: string;
  readonly subjectHash: string;
  readonly provider: ConnectorProvider;
  readonly account?: string | undefined;
  readonly apps?: readonly string[] | undefined;
}) {
  if (input.account !== undefined && input.account !== "primary") {
    return undefined;
  }
  const theirs = standInsOf(input.provider);
  const apps =
    input.apps === undefined
      ? theirs
      : input.apps.filter((app) => theirs.includes(app));
  if (apps.length === 0) return undefined;
  // A read that fails takes them anyway: they asked for this provider to go.
  const ours = await listConnectorAccounts(input.userId, input.provider).catch(
    () => []
  );
  if (
    ours.some(
      (one) => input.account !== undefined && one.account !== input.account
    )
  ) {
    return undefined;
  }
  const gone: Exclude<AppDisconnect, { readonly outcome: "none" }>[] = [];
  for (const app of apps) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two apps at most, one after the other.
    const one = await disconnectApp({
      userId: input.userId,
      subjectHash: input.subjectHash,
      app,
    }).catch((cause: unknown) => {
      logFailure("held app disconnect", cause);
      return { outcome: "pending" } as const;
    });
    if (one.outcome !== "none") gone.push(one);
  }
  return gone.length === 0 ? undefined : gone;
}

/** The receipt's first line, by what the vendor said: the connect words where it went as asked. */
export function vendorLineOf(step: DisconnectVendorStep) {
  const words = controlPlane.copy.connect;
  const rights = controlPlane.copy.rights;
  switch (step) {
    case "revoked":
      return words.disconnected;
    case "not_at_vendor":
      return words.disconnectedHere;
    case "failed":
      return rights.disconnectRevokeFailed;
    default:
      return rights.disconnectKeyOnly;
  }
}

/**
 * A disconnect they asked for, from chat or from the app, and its receipt (MC-06, W-45, decision
 * RR12): on the app's deletion row, as counts by store and never a word, and in the words they
 * read. The row also says its sessions are owed an end, which the sweep gives every conversation
 * of theirs, because a session that read the account holds what it read.
 *
 * What the connection service holds for this provider in place of a grant of ours goes with it
 * (OLK14): every stand-in app (Outlook and Teams for Microsoft), or the ones `apps` names, deleted
 * there before our own grants go; a code project their data went into ends, as our own grant's
 * does; and the sessions are owed an end, since a session that read them holds what it read. The
 * receipt says "deleted what I kept of it" only once all of that has happened.
 */
export async function disconnectWithReceipt(input: {
  readonly userId: string;
  readonly subjectHash: string;
  readonly market: string;
  readonly provider: ConnectorProvider;
  readonly account?: string | undefined;
  /** The account page's one app (OLK14): only it of the provider's stand-ins goes. */
  readonly apps?: readonly string[] | undefined;
}) {
  const id = await startAppDeletion(db, {
    userId: input.userId,
    subjectHash: input.subjectHash,
    market: input.market,
    scope: "disconnect",
    provider: input.provider,
    account: input.account,
    now: new Date(),
  }).catch((cause: unknown) => {
    logFailure("disconnect record", cause);
    return undefined;
  });
  // Our copies of drafts saved through an account the service held, and the style note learnt
  // from it, go with that account as it is asked to go (OLK27): counted here, before and after.
  const copiesHeld = () =>
    grantCopiesOf(db, {
      userId: input.userId,
      provider: input.provider,
    }).catch(() => undefined);
  const beforeStandIns = await copiesHeld();
  const standIns = await standInsGone(input);
  const afterStandIns =
    standIns === undefined ? beforeStandIns : await copiesHeld();
  const outcome = await disconnectAccounts({
    userId: input.userId,
    subjectHash: input.subjectHash,
    reason: "asked",
    provider: input.provider,
    account: input.account,
  });
  const reached: Partial<Record<DisconnectStore, number>> = {
    ...outcome.reached,
  };
  const incomplete: DisconnectStore[] = [...outcome.incomplete];
  if (standIns !== undefined) {
    // Each account the service held is access that went, as a grant of ours is (the first line).
    reached.grant = (reached.grant ?? 0) + standIns.length;
    if (beforeStandIns !== undefined && afterStandIns !== undefined) {
      const drafts = beforeStandIns.drafts - afterStandIns.drafts;
      const notes = beforeStandIns.styleNotes - afterStandIns.styleNotes;
      if (drafts > 0) reached.drafts = (reached.drafts ?? 0) + drafts;
      if (notes > 0) reached.style_note = (reached.style_note ?? 0) + notes;
    }
    // A code project their data went into ends, as it does with a grant of ours (HX167); where one
    // of ours went, its own disconnect has done it already.
    if (outcome.removed === 0) {
      const workspace = await forgetWorkspaceOfAccount({
        userId: input.userId,
        market: input.market,
        account: input.provider,
        held: outcome.held || outcome.holdUnread,
      }).catch((cause: unknown) => {
        logFailure("held app disconnect", cause);
        return undefined;
      });
      const projects = workspace?.projects ?? 0;
      if (projects > 0) {
        reached.code_projects = (reached.code_projects ?? 0) + projects;
      }
      if (
        (workspace === undefined || workspace.incomplete.length > 0) &&
        !incomplete.includes("code_projects")
      ) {
        incomplete.push("code_projects");
      }
    }
  }
  // Their sessions end next, by the sweep, unless a legal hold keeps what they hold or nothing
  // came from the account at all, when there is nothing in them to end. An account the service
  // held may have been read, so it counts as something that came (OLK14).
  const touched = Object.values(reached).some((count) => count > 0);
  const owesSessions = touched && !outcome.held && !outcome.holdUnread;
  if (owesSessions) reached.sessions = 1;
  const heldStep = standIns?.map(heldStepOf).reduce(worseStep);
  const receipt: DisconnectReceipt = {
    provider: controlPlane.copy.connect.providers[input.provider],
    connected: outcome.removed > 0 || standIns !== undefined,
    deleted: disconnectStores.flatMap((store) => {
      const count = reached[store] ?? 0;
      return count > 0 ? [{ store, count }] : [];
    }),
    vendor:
      heldStep === undefined
        ? vendorStepOf(input.provider, outcome)
        : worseStep(
            outcome.removed > 0
              ? vendorStepOf(input.provider, outcome)
              : "revoked",
            heldStep
          ),
    held: outcome.held,
    holdUnread: outcome.holdUnread,
    incomplete,
    keptForOthers: outcome.keptForOthers,
  };
  if (id !== undefined) {
    await finishAppDeletion(db, {
      id,
      deletedHereAt: new Date(),
      held: outcome.holdUnread ? "unread" : outcome.held,
      vendorStep: receipt.vendor,
      counts: receiptCounts(receipt),
    }).catch((cause: unknown) => {
      logFailure("disconnect record", cause);
    });
    if (!owesSessions) {
      await markSessionsEnded(db, id, new Date()).catch((cause: unknown) => {
        logFailure("disconnect record", cause);
      });
    }
  }
  return { outcome, receipt, owesSessions, standIns };
}

/**
 * One app the connection service holds, disconnected on the account page (OLK14). One our own
 * tools read through its relay (Outlook) keeps what they read under its provider here, so where no
 * account of ours at that provider holds the same stores it goes as "disconnect Microsoft" takes
 * it, for that app alone: deleted at the service, with its copies, the work that held its tools, a
 * code project it went into, and their sessions by the sweep, on a deletion row like any
 * disconnect. Every other app, one beside an account of ours, and a row already going are deleted
 * at the service alone, as before.
 */
export async function disconnectStandIn(input: {
  readonly userId: string;
  readonly subjectHash: string;
  readonly market: string;
  readonly app: string;
}): Promise<AppDisconnect> {
  const provider = readThroughRelay.get(input.app);
  const atServiceAlone = () =>
    disconnectApp({
      userId: input.userId,
      subjectHash: input.subjectHash,
      app: input.app,
    });
  if (provider === undefined) return atServiceAlone();
  const [ours, states] = await Promise.all([
    listConnectorAccounts(input.userId, provider).catch(() => undefined),
    appStatesOf(input.userId).catch(() => undefined),
  ]);
  if (
    ours === undefined ||
    ours.length > 0 ||
    states?.has(input.app) !== true
  ) {
    return atServiceAlone();
  }
  const { standIns } = await disconnectWithReceipt({
    userId: input.userId,
    subjectHash: input.subjectHash,
    market: input.market,
    provider,
    account: "primary",
    apps: [input.app],
  });
  return standIns?.[0] ?? { outcome: "none" };
}

/** What the disconnect tool says, in fixed words, before a model adds anything. */
export async function disconnectFromTurn(
  auth: SessionAuth,
  provider: ConnectorProvider = googleProvider,
  account?: string
) {
  const turn = turnAttributes(auth);
  const userId = connectionOwner(auth);
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  if (!turn || !userId || !principal) {
    return {
      said: false,
      note: "This only works in a conversation with the person themselves.",
    };
  }
  const { receipt, owesSessions, outcome } = await disconnectWithReceipt({
    userId,
    subjectHash: turn.subjectHash,
    market: turn.market,
    provider,
    account,
  });
  // This session read the account, so it ends as soon as this turn is over, with its rows, and
  // their next message starts a new one (`endSessionThatHeardIt`); the sweep ends the others.
  if (owesSessions) {
    await recordTurnProgress(db, turn.turnKey, {
      tags: { session_retired: "forgot" },
    }).catch((cause: unknown) => {
      logFailure("disconnect session", cause);
    });
  }
  const drawn = disconnectReceiptLines({
    copy: controlPlane.copy.rights,
    receipt,
    vendorLine: fillProvider(vendorLineOf(receipt.vendor), provider),
  });
  // Another account at this provider stays, so nothing kept from it went (SAF43): the second line
  // says that, and when it goes, in place of "Nothing else ... was kept here", which was untrue.
  const lines = outcome.keptForOthers
    ? [
        drawn[0] ?? "",
        fillProvider(controlPlane.copy.rights.disconnectOthersKeep, provider),
        ...drawn.slice(2),
      ].filter(Boolean)
    : drawn;
  // With nothing connected there was no access to take back, so the first line says that, and
  // whatever was still kept from an earlier connection is listed after it.
  const text = fillName(
    controlPlane,
    receipt.connected
      ? lines.join("\n")
      : [
          fillProvider(controlPlane.copy.connect.notConnected, provider),
          ...(receipt.deleted.length > 0 ? lines.slice(1) : []),
        ].join("\n")
  );
  const landed = await answerInTurn(
    turn,
    personFromTurn(turn, principal),
    `disconnect-${provider}`,
    text
  );
  return {
    said: landed,
    note: landed
      ? "They have been told, in fixed words, with the receipt. Add nothing."
      : "That did not reach them. Add nothing about it.",
  };
}
