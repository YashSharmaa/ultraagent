/**
 * Watching the agent work, and taking over from a watch (decision SW3, the founders' ruling N7).
 *
 * A watch is a live link (`live_handoffs`, kind `watch`) that opens the same phone page as a
 * hand-over, drawing the agent's browser as it works, frames only, with nothing from the phone
 * reaching it. It is minted once a job, on an address a phone can open (LK6), only where the
 * market has `watchMode` and the site gets a live view at all. Its token is worked out again from
 * the row and this deployment's secret whenever its buttons are drawn, so only its hash is kept.
 *
 * [Take over] hands them the browser on that same screen: it is held past its reaper, the adapter
 * refuses the agent, and its row says so, before the screen takes a single tap. The worker's next
 * step waits a take-over out for up to 20 seconds, so a quick look and a tap never stop the job;
 * a longer one is a hand-over the worker asks about (`hand_to_person`, `person_asked`), which lands
 * on the same row (`adoptWatch` in `offer.ts`). Handing it back makes it a watch again.
 */
import { productionComposition } from "@compose/production";
import { domainPolicyFor, hostOfAddress } from "@core/browser/domains";
import {
  handoffAllowed,
  handoffTimers,
  timersFor,
} from "@core/browser/handoff";
import { browserPurposeRefusal } from "@core/browser/live-policy";
import { channelIdSchema } from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import { db } from "@db";
import { setBrowserHolder } from "@db/services/browsers";
import {
  browserOwnerOf,
  latestLiveHandoffOf,
  mintLiveWatch,
  openLiveWatchOfTask,
  settleLiveHandoff,
  takeLiveWatch,
  watchInteractionOf,
} from "@db/services/live-handoffs";
import type { LiveHandoffRow } from "@db/services/live-handoffs";
import { readConversationForProactive } from "@db/services/proactive";
import { readTask } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { publicOrigin } from "@shared/environment/origin";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { auditLater, logFailure, traceMetric } from "../messaging/trace";

/** How long a watch link opens, and how long a watch stays open, at most: a job's life. */
const watchLinkMs = 60 * 60_000;
export const watchSessionMs = watchLinkMs;
/** A take-over the worker has not asked about yet is waited out this long by its next step. */
const takeOverWaitMs = 20_000;
const takeOverPollMs = 1000;

/** The two addresses a watch opens at: to watch, and to take over at once. */
export interface WatchLink {
  readonly id: string;
  readonly url: string;
  readonly takeUrl: string;
}

async function planeNow() {
  return (await productionComposition.source.effective()).plane;
}

/**
 * Why nobody may watch here, as a code, or undefined where they may: the market's live view and
 * its watch mode, then the site, which gets no live view at all when it is held back.
 */
function watchRefusal(
  plane: ControlPlane,
  market: string,
  pageUrl: string | undefined,
  now = Date.now()
) {
  const config = plane.markets[market];
  if (!config) return "market.unknown";
  const refused = browserPurposeRefusal({ plane, now }, market, config, {
    kind: "watch",
  });
  if (refused) return refused.code;
  if (pageUrl === undefined) return undefined;
  const host = hostOfAddress(pageUrl);
  if (!host) return "site.unknown";
  const { policy } = domainPolicyFor(
    host,
    plane.browser.domains,
    plane.browser.stops
  );
  return policy === "allow" ? undefined : `site.${policy}`;
}

/** Whether they may take over from a watch here, as `person_asked` (N7). */
export function takeOverAllowed(
  plane: ControlPlane,
  market: string,
  pageUrl: string
) {
  return (
    handoffAllowed({ plane, now: Date.now() }, market, pageUrl, "person_asked")
      .kind === "live"
  );
}

/**
 * The task's watch link for its browser: minted once a job, and the same one every time after.
 * Undefined where watching is off for the market or the site, where no address of ours opens on a
 * phone (LK6), while a hand-over is open, or for a browser that is not the task's person's.
 */
export async function watchLinkFor(input: {
  readonly task: Pick<
    TaskRow,
    | "id"
    | "userId"
    | "market"
    | "conversationId"
    | "status"
    | "subjectHash"
    | "traceId"
  >;
  readonly browserSessionId: string;
  readonly pageUrl?: string | undefined;
}): Promise<WatchLink | undefined> {
  const { task } = input;
  if (task.status !== "running" && task.status !== "waiting_approval") {
    return undefined;
  }
  if (publicOrigin() === undefined) return undefined;
  const plane = await planeNow();
  if (watchRefusal(plane, task.market, input.pageUrl) !== undefined) {
    return undefined;
  }
  const owner = await browserOwnerOf(db, input.browserSessionId);
  if (
    owner?.workspaceId !==
    accessScopeForUser(`better-auth:${task.userId}`).workspaceId
  ) {
    return undefined;
  }
  const conversation = await readConversationForProactive(
    db,
    task.conversationId
  );
  const channel = channelIdSchema.safeParse(conversation?.channel);
  if (!conversation || !channel.success) return undefined;
  const minted = await mintLiveWatch(db, {
    userId: task.userId,
    workspaceId: owner.workspaceId,
    browserSessionId: input.browserSessionId,
    taskId: task.id,
    conversationId: task.conversationId,
    channel: channel.data,
    market: task.market,
    now: Date.now(),
    linkMs: watchLinkMs,
    traceId: task.traceId,
  });
  if (!minted) return undefined;
  if (minted.fresh) {
    auditLater({
      type: "browser.human_handoff",
      actor: { kind: "agent" },
      subject: task.subjectHash,
      target: { kind: "browser_session", id: input.browserSessionId },
      market: task.market,
      channel: channel.data,
      reasonCode: "watch",
      decision: "offered",
      traceId: task.traceId,
    });
  }
  const origin = publicOrigin();
  if (origin === undefined) return undefined;
  return {
    id: minted.row.id,
    url: `${origin}/live/${minted.token}`,
    takeUrl: `${origin}/live/take/${minted.token}`,
  };
}

function ctlOf(row: Pick<LiveHandoffRow, "market">, subjectHash?: string) {
  return {
    market: row.market,
    signal: AbortSignal.timeout(10_000),
    correlationHash: subjectHash,
  };
}

/**
 * The address the browser is on, from its own navigations, for a take-over's site check. Asked as
 * the task's person, as every port call is, so a market at `internal` lets its own people through.
 */
export async function pageOfBrowser(
  row: Pick<LiveHandoffRow, "browserSessionId" | "market" | "taskId">
) {
  const task = await readTask(db, row.taskId);
  let last: string | undefined;
  try {
    for await (const event of productionComposition
      .stackFor(row.market)
      .browser.navigations(
        row.browserSessionId,
        new Date(0).toISOString(),
        ctlOf(row, task?.subjectHash)
      )) {
      last = event.url;
    }
  } catch {
    return undefined;
  }
  return last;
}

/**
 * They took over the watch they have open: from this moment the browser is theirs, held past its
 * reaper, refused to the agent by the adapter and by its row, and the row says so, before the
 * screen takes a single tap. Undefined once it is theirs, or why not, as a code.
 */
export async function takeOverWatch(
  row: LiveHandoffRow,
  pageUrl: string | undefined
): Promise<string | undefined> {
  if (row.kind !== "watch" || row.state !== "opened") return "watch.not_open";
  if (row.takenAt !== null) return undefined;
  const plane = await planeNow();
  const site = pageUrl ?? "";
  if (site === "" || !takeOverAllowed(plane, row.market, site)) {
    return "toggle.live_view_purpose_off";
  }
  // Watching is asked again at the tap, not only when the link was made: a watch left open while
  // its market moved off watch mode (a kill, or a status below internal) takes nothing over, and
  // the browser is not touched.
  const watchOff = watchRefusal(plane, row.market, site);
  if (watchOff !== undefined) return watchOff;
  const task = await readTask(db, row.taskId);
  if (task?.status !== "running" && task?.status !== "waiting_approval") {
    return "task.ended";
  }
  const market = plane.markets[row.market];
  const timers = market ? timersFor(market) : handoffTimers;
  const now = Date.now();
  const port = productionComposition.stackFor(row.market).browser;
  try {
    await port.hold(
      row.browserSessionId,
      now + timers.sessionMs + timers.extensionMs,
      ctlOf(row, task.subjectHash)
    );
    await port.control(
      row.browserSessionId,
      "person",
      ctlOf(row, task.subjectHash)
    );
    await setBrowserHolder(row.browserSessionId, "person");
  } catch (cause) {
    logFailure("live take over", cause);
    return "browser.unavailable";
  }
  const taken = await takeLiveWatch(db, {
    id: row.id,
    now,
    sessionMs: timers.sessionMs,
  });
  auditLater({
    type: "browser.human_handoff",
    actor: { kind: "user" },
    subject: task.subjectHash,
    target: { kind: "browser_session", id: row.browserSessionId },
    market: row.market,
    channel: row.channel,
    reasonCode: "person_asked",
    decision: taken ? "taken" : "already_taken",
    traceId: row.traceId ?? undefined,
  });
  traceMetric("live.outcome", 1, {
    market: row.market,
    channel: row.channel,
    outcome: "taken",
  });
  return undefined;
}

/**
 * Whether this browser is held through a take-over from a watch that no worker asked about: one
 * still theirs, or one they handed back that the worker's next step has not taken back yet.
 */
function watchHold(row: LiveHandoffRow | undefined) {
  return (
    row?.kind === "watch" &&
    row.state === "opened" &&
    row.interactionId === watchInteractionOf(row.taskId) &&
    (row.takenAt !== null || row.returnedAt !== null)
  );
}

/**
 * The worker's next step while its browser is held through a take-over from a watch (decision
 * SW3). One still theirs is waited out for up to 20 seconds, so a quick look and a tap never stop
 * the job; once they have handed it back, this step takes the browser back for the agent
 * (`release`), and says whether they pressed something that commits while it was theirs, so the
 * run's every later commit asks again (plan 3.10). Undefined where the step may not take it back:
 * a hand-over the worker asked for ends at their answer, and one still theirs after the wait is
 * one the worker hands over itself (`person_asked`). Nothing is read on any other step: only a
 * browser whose row says the person holds it comes here.
 */
export async function takeOverWaited(
  sessionId: string,
  release: () => Promise<void>
): Promise<{ readonly personCommitted: boolean } | undefined> {
  const first = await latestLiveHandoffOf(db, sessionId);
  if (!first || !watchHold(first)) return undefined;
  let row = first;
  const until = Date.now() + takeOverWaitMs;
  /* oxlint-disable eslint/no-await-in-loop -- Each look waits for the one before it. */
  while (row.takenAt !== null) {
    if (Date.now() >= until) return undefined;
    await new Promise((resolve) => {
      setTimeout(resolve, takeOverPollMs).unref();
    });
    const next = await latestLiveHandoffOf(db, sessionId);
    if (!next || next.id !== first.id || !watchHold(next)) return undefined;
    row = next;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await release();
  return { personCommitted: row.personCommitted };
}

/**
 * Whether they hold this browser now through a take-over from a watch (decision FS6): taken, not
 * handed back or settled, and inside its session. A job that ends while they hold it, a worker
 * giving up after the 20 seconds above among them, leaves it with them: the task's browsers are
 * closed once they hand it back or their hold runs out, never under their hands.
 */
export async function heldThroughTakeOver(sessionId: string, now = Date.now()) {
  const row = await latestLiveHandoffOf(db, sessionId);
  if (row?.kind !== "watch" || row.state !== "opened") return false;
  if (row.takenAt === null) return false;
  return row.sessionEndsAt === null || row.sessionEndsAt.getTime() > now;
}

/**
 * Every watch of a task that has ended, settled with nothing said: the job's result speaks, and a
 * screen still open is told it ended. One they took over is left to its own ending.
 */
export async function endWatchesOfTask(taskId: string) {
  const row = await openLiveWatchOfTask(db, taskId);
  if (row?.takenAt !== null) return false;
  const settled = await settleLiveHandoff(db, {
    id: row.id,
    to: row.state === "opened" ? "returned" : "expired",
    now: Date.now(),
  });
  return settled !== undefined;
}

/**
 * Why an open watch may not go on, from the config alone (in memory), so a phone's socket can ask
 * it every second: the market switched watching off, or the site was stopped (decision CB1). One
 * they took over answers to the hand-over's own rules, in `offer.ts`.
 */
export async function watchWithdrawnCode(
  row: Pick<LiveHandoffRow, "market">,
  site: string | undefined
) {
  const plane = await planeNow();
  return watchRefusal(
    plane,
    row.market,
    site === undefined ? undefined : `https://${site}/`
  );
}
