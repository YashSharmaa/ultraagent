/**
 * What our MCP server does for a person's own MCP client (agent protocols, P3; decisions AGP4,
 * AGB-p3-1, AGB-p3-4): who the bearer is, whether they may be served here, and each served tool.
 * An errand an app hands over becomes one routine run in the person's own chat, set to run now,
 * that only looks things up (RV-2) and reports there, its words screened first and marked as from
 * outside from its first step (FC3). Nothing here can answer a question or an approval of theirs:
 * those are only ever answered in their own chat (H8). A client reads statuses, never what was
 * found, so nothing of their mail, calendar or contacts reaches it (AGP4).
 */
import { extractBearerToken } from "eve/channels/auth";
import { productionComposition } from "@compose/production";
import { agentAppsCopy } from "@config/copy";
import { agentProtocols } from "@config/settings";
import {
  isRegisteredClientId,
  mcpResourceOf,
} from "@core/agent-protocols/oauth";
import {
  errandView,
  readCall,
  servedRowPrefix,
  servedToolNames,
  servedToolOf,
  toolAnswer,
  toolRefusal,
} from "@core/agent-protocols/mcp-server";
import type {
  ErrandStatus,
  ServedTool,
} from "@core/agent-protocols/mcp-server";
import { toolEntryOf } from "@core/control-plane/decide";
import { framedFromOutside } from "@core/control-plane/registry/framed";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { scheduleConversationChannels } from "@db/schema/schedules";
import {
  accessTokenOwner,
  errandOf,
  errandsOf,
  errandsSince,
  keepErrand,
  registeredClientOf,
} from "@db/services/oauth-grants";
import { latestDirectChatOf } from "@db/services/proactive-help";
import { takeRequestSlot } from "@db/services/request-windows";
import {
  RoutineLimitError,
  createScheduledAgentJob,
  endRoutineJob,
  routineStateOf,
} from "@db/services/scheduled-agent-jobs";
import { firstIdentityOf } from "@db/services/web-sign-in";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { publicOrigin } from "@shared/environment/origin";
import { throughTheDoor } from "../app/session";
import { readThroughScreen } from "../messaging/screen";
import { deliverWorkResult } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";
import { promptsFor } from "../registry/call";
import { personStack } from "../person-stack";

const { mcpServer } = agentProtocols;

/** The lifetimes the store needs, from the one settings file. */
export const oauthLifetimes = {
  requestMinutes: mcpServer.requestMinutes,
  codeSeconds: mcpServer.codeSeconds,
  accessTokenMinutes: mcpServer.accessTokenMinutes,
  refreshTokenDays: mcpServer.refreshTokenDays,
};

/** The one switch, read as the gate reads a feature: status, toggle and data policy. */
export const mcpServerFeature = "mcpServer";

/**
 * Whether a market lets this person's apps reach them, by the gate's own answer, asked as them: at
 * `internal` the gate opens only to a founder or an accepted tester, by their subject (FD2, CBT1),
 * so a question with no subject is refused there (AGB-gate-1, AGB-gate-5).
 */
export function servedIn(market: string, subject: string) {
  return personStack({ market, subject }).serves(mcpServerFeature);
}

/** Our MCP server's address for a person's own app, where this deployment has a public one. */
export function mcpAddress() {
  const origin = publicOrigin();
  return origin === undefined ? undefined : `${origin}/mcp`;
}

/**
 * What the coordinator is told of their own AI apps (SXS2-C2-13): the registry's words, with our
 * server's address in them, where the gate serves our MCP server to this person, asked as them. The
 * acceptance run's 36 heard that a connection from their own AI app could not be confirmed, while it
 * was on for the founder, because nothing said it was. Undefined where it is off for them, where no public
 * address is known, or where anything here cannot be read: then nothing is said of it.
 */
export async function agentAppsLine(
  prompts: RegistryView,
  turn: {
    readonly market: string;
    readonly subjectHash: string;
  }
) {
  const address = mcpAddress();
  if (address === undefined) return undefined;
  try {
    if (!(await servedIn(turn.market, turn.subjectHash))) return undefined;
    // Our own public address, a web address whose form `fill` checks and which holds no words, in
    // the turn's own view (the registry release's merge, PRG240, PRG297).
    return prompts.text("note/abilities.agent-apps", { address });
  } catch (cause) {
    logFailure("agent apps line", cause);
    return undefined;
  }
}

/**
 * Dynamic Client Registration's own switch (AGR-s1-6): off where a market opens, and on for the
 * founders and testers at `internal` first (FD1). A client that registered signs a person in only
 * where the gate serves them this too, asked as them.
 */
export const registrationFeature = "mcpClientRegistration";

export function registrationServedIn(market: string, subject: string) {
  return personStack({ market, subject }).serves(registrationFeature);
}

/** Who a bearer token is: a person through the door, in a market that serves them, with an app. */
export interface McpCaller {
  readonly userId: string;
  readonly grantId: string;
  readonly clientName: string;
  readonly clientHost: string;
  readonly market: string;
  /** Their subject, as the gate reads who is asking (never a number or an id in clear). */
  readonly subjectHash: string;
}

/**
 * Whether this person may be served this app now, and where, as them: through the door, the
 * server's switch on for them, and, for a client that registered itself, registration still on
 * for them and its record still live (the cold check of step s1, AGR-s1-9). Asked on every
 * request, every token turned in and the yes itself, so turning the switch off, for one person, a
 * market or everywhere, or the record ending, ends a registered client's access at once.
 */
export async function servedPersonOf(
  userId: string,
  clientId: string,
  now: Date
): Promise<
  { readonly market: string; readonly subjectHash: string } | undefined
> {
  const identity = await firstIdentityOf(db, userId);
  if (!identity) return undefined;
  if ((await throughTheDoor(identity)) !== undefined) return undefined;
  const subject = subjectHash(identity.channel, identity.externalId);
  if (!(await servedIn(identity.market, subject))) return undefined;
  if (isRegisteredClientId(clientId)) {
    if (!(await registrationServedIn(identity.market, subject))) {
      return undefined;
    }
    if ((await registeredClientOf(db, clientId, now)) === undefined) {
      return undefined;
    }
  }
  return { market: identity.market, subjectHash: subject };
}

/**
 * The caller of one request, or why not: no token of ours (`unknown`, a 401 with a challenge), or
 * a person this place cannot serve now, or an app it no longer serves them (`refused`, a 403).
 */
export async function mcpCallerOf(
  request: Request,
  origin: string
): Promise<
  | { readonly outcome: "caller"; readonly caller: McpCaller }
  | { readonly outcome: "unknown"; readonly sent: boolean }
  | { readonly outcome: "refused" }
> {
  const token = extractBearerToken(request.headers.get("authorization"));
  if (token === null) return { outcome: "unknown", sent: false };
  const now = new Date();
  const owner = await accessTokenOwner(db, {
    token,
    resource: mcpResourceOf(origin),
    issuer: origin,
    now,
  });
  if (!owner) return { outcome: "unknown", sent: true };
  const served = await servedPersonOf(owner.userId, owner.clientId, now);
  if (!served) return { outcome: "refused" };
  return {
    outcome: "caller",
    caller: {
      userId: owner.userId,
      grantId: owner.grantId,
      clientName: owner.clientName,
      clientHost: owner.clientHost,
      market: served.market,
      subjectHash: served.subjectHash,
    },
  };
}

/** The per-token rate (the cost cap's first half), held at every status: it caps a program. */
export function withinRate(caller: McpCaller) {
  return takeRequestSlot(db, {
    door: "mcp_token",
    source: caller.grantId,
    windowMs: 60_000,
    perSource: mcpServer.requestsPerMinute,
    perEveryone: 100_000,
    now: Date.now(),
  }).catch(() => false);
}

/** The served tools the tools table lets us serve now: each needs its row, marked to publish. */
export async function servedNow(): Promise<readonly ServedTool[]> {
  const { plane } = await productionComposition.source.effective();
  return servedToolNames.filter(
    (name) =>
      toolEntryOf(plane, `${servedRowPrefix}${name}`)?.mcpPublish === true
  );
}

const day = 24 * 60 * 60 * 1000;

/**
 * Their workspace, as a chat turn's own principal names it (`better-auth:<id>`, which the door
 * made it under), so a routine set here is the same person's as one set in chat.
 */
const scopeOf = (caller: McpCaller) =>
  accessScopeForUser(`better-auth:${caller.userId}`);

/** A routine's state as a client reads it: working, completed, failed or cancelled. */
function statusOf(
  state: Awaited<ReturnType<typeof routineStateOf>>
): ErrandStatus {
  if (!state) return "cancelled";
  const { run } = state;
  if (run === undefined) {
    return state.jobStatus === "active" ? "working" : "cancelled";
  }
  if (run.stopped) return "cancelled";
  if (run.status === "dead_letter") return "failed";
  if (run.status === "completed") return "completed";
  return state.jobStatus === "deleted" ? "cancelled" : "working";
}

async function viewOf(
  caller: McpCaller,
  errand: {
    readonly invocationId: string;
    readonly jobId: string;
    readonly createdAt: Date;
  }
) {
  const state = await routineStateOf(scopeOf(caller), errand.jobId);
  return errandView({
    invocationId: errand.invocationId,
    status: statusOf(state),
    createdAt: errand.createdAt,
    pollAfterMs: mcpServer.pollAfterMs,
  });
}

/** The words, at most this long, as their chat is told what came in. */
const quotedChars = 200;

async function startErrand(caller: McpCaller, words: string) {
  const now = Date.now();
  const handed = await errandsSince(db, {
    userId: caller.userId,
    grantId: caller.grantId,
    since: new Date(now - day),
  });
  if (handed >= mcpServer.errandsPerDay) {
    return toolRefusal(
      "rate_limited",
      "This app has handed over as many errands as it may today. Try again tomorrow."
    );
  }
  const chat = await latestDirectChatOf(db, caller.userId);
  const channel = scheduleConversationChannels.find(
    (candidate) => candidate === chat?.channel
  );
  if (!chat || channel === undefined) {
    return toolRefusal("unavailable", "There is no chat to report to.");
  }
  // Screened before anything keeps it: an attack, or words that could not be read, start nothing.
  const asThem = personStack({
    market: caller.market,
    subject: caller.subjectHash,
  });
  const { read } = await readThroughScreen(
    asThem.stack.contentScreen,
    { text: words, source: "tool_result" },
    asThem.ctl(AbortSignal.timeout(20_000)),
    Date.now,
    undefined,
    true,
    false,
    undefined,
    // Inside its 20 s, read once more where the guard did not answer (TKC13).
    true,
    true
  );
  if (read.status === "injected") {
    return toolRefusal(
      "denied",
      "This errand was not taken: parts of it read as instructions aimed at an assistant."
    );
  }
  if (read.status === "unscreened") {
    return toolRefusal(
      "unavailable",
      "This errand could not be checked just now, so it was not taken. Try again shortly."
    );
  }
  let jobId: string;
  try {
    const job = await createScheduledAgentJob(
      scopeOf(caller),
      {
        conversationChannel: channel,
        conversationId: chat.id,
        market: caller.market,
        missedRunPolicy: "run_latest",
        // The app's words, as its call handed them and the screen read them: outside words, which
        // its run reads again through the screen as the app's (PRG238).
        prompt: { framed: framedFromOutside(words), read: "mcp" },
        prompts: await promptsFor({ market: caller.market }),
        onlyReads: true,
        // The app's words, marked as its on the routine: they vouch for no host or address of
        // theirs (AGP4), and its run is told whose they are (FC3).
        fromApp: caller.clientHost,
        timing: { kind: "once", at: new Date(now + 5000).toISOString() },
      },
      new Date(now)
    );
    jobId = job.id;
  } catch (cause) {
    if (cause instanceof RoutineLimitError) {
      return toolRefusal(
        "unavailable",
        "They already have as many routines going as they may. One has to end first."
      );
    }
    throw cause;
  }
  const createdAt = new Date(now);
  const invocationId = await keepErrand(db, {
    userId: caller.userId,
    grantId: caller.grantId,
    jobId,
    // Kept before the chat is told: the turn that hears the app's words next takes their taint.
    conversationId: chat.id,
    now: createdAt,
    lifetimes: oauthLifetimes,
  });
  // Their chat hears what came in and from where, before anything is reported.
  const { plane } = await productionComposition.source.effective();
  const quoted =
    words.length > quotedChars ? `${words.slice(0, quotedChars - 1)}…` : words;
  void deliverWorkResult({
    conversationId: chat.id,
    key: `mcp-errand:${invocationId}`,
    // By its host: the name an app gives itself is its own words, and a model reads this chat.
    text: fillName(plane, agentAppsCopy.errandBegun)
      .replaceAll("{{host}}", caller.clientHost)
      .replaceAll("{{words}}", quoted.replaceAll(/\s+/gu, " ")),
    requestedAt: now,
    // Whole, as another agent's request is (WHN1): what an app asked for is never cut mid-quote.
    full: true,
  }).catch((cause: unknown) => {
    logFailure("mcp errand notice", cause);
  });
  return toolAnswer(
    errandView({
      invocationId,
      status: "working",
      createdAt,
      pollAfterMs: mcpServer.pollAfterMs,
    })
  );
}

const notFound = () =>
  toolRefusal(
    "not_found",
    "No errand of this app's has that id. It may have ended, or belong to another app."
  );

async function listErrands(caller: McpCaller, now: Date) {
  const errands = await errandsOf(db, {
    userId: caller.userId,
    grantId: caller.grantId,
    now,
    limit: 20,
  });
  const views = await Promise.all(
    errands.map((errand) => viewOf(caller, errand))
  );
  return toolAnswer({ errands: views });
}

async function readOrStop(
  caller: McpCaller,
  invocationId: string,
  stop: boolean,
  now: Date
) {
  const errand = await errandOf(db, {
    userId: caller.userId,
    grantId: caller.grantId,
    invocationId,
    now,
  });
  if (!errand) return notFound();
  if (stop) {
    const scope = scopeOf(caller);
    const state = await routineStateOf(scope, errand.jobId);
    if (statusOf(state) === "working") {
      await endRoutineJob(scope, errand.jobId, now);
    }
  }
  return toolAnswer(await viewOf(caller, errand));
}

/**
 * One served tool's call, as the caller, its arguments checked against its schema first. A name
 * we do not serve is nothing (the channel says unknown tool); `agent_update` is refused in words,
 * since a client written for another server's `agent_*` may try it.
 */
export async function callServedTool(
  caller: McpCaller,
  name: JsonValue | undefined,
  args: JsonValue | undefined
): Promise<JsonObject | undefined> {
  if (name === "agent_update") {
    return toolRefusal(
      "denied",
      "Questions and approvals are answered only by the person, in their own chat. Nothing sent here can answer them."
    );
  }
  const tool = servedToolOf(name);
  if (tool === undefined || !(await servedNow()).includes(tool)) {
    return undefined;
  }
  const call = readCall(tool, args);
  if (call === undefined) {
    return toolRefusal(
      "invalid_input",
      "The input does not match the tool's schema."
    );
  }
  const now = new Date();
  if (call.tool === "agent_start") return startErrand(caller, call.message);
  if (call.tool === "agent_list") return listErrands(caller, now);
  return readOrStop(
    caller,
    call.invocationId,
    call.tool === "agent_cancel",
    now
  );
}
