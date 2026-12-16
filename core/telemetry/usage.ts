/**
 * The usage counts' rules, pure (decision OV8): what an
 * event adds to one identity's lifetime totals and to its own local day, how a session starts and
 * ends, and when an account is active, engaged and activated. Counts, codes, days and durations:
 * nothing here reads a word anyone wrote, and only the latest sign-up, activation, last-active and
 * session-start moments are kept per person, each overwritten, never a history and never a zone.
 */

const inboundKinds = [
  "text",
  "voice",
  "photo",
  "file",
  "tap",
  "reaction",
] as const;
export type InboundKind = (typeof inboundKinds)[number];

/** Google Analytics' default. Run once at 10 and 60 to show it doesn't drive results. */
const sessionGapMs = 30 * 60_000;

/** How long a day's row is kept; the fold carries it on into rows that name nobody. */
export const usageDaysKeptDays = 35;

/** What an attachment makes a message, by its first attachment; words alone are text. */
export function inboundKindOf(
  attachments: readonly { readonly kind: string }[]
): InboundKind {
  const [first] = attachments;
  switch (first?.kind) {
    case "voice":
    case "audio":
      return "voice";
    case "image":
    case "video":
      return "photo";
    case "document":
      return "file";
    default:
      return "text";
  }
}

/**
 * A market's reference zone, for an identity whose own zone is not known: a
 * number gives no zone in Australia, and the account's own zone is never copied here.
 */
const referenceZones = {
  in: "Asia/Kolkata",
  au: "Australia/Sydney",
  us: "America/New_York",
} as const satisfies Readonly<Record<string, string>>;

function referenceZoneOf(
  table: Readonly<Record<string, string>>,
  market: string
) {
  return Object.hasOwn(table, market) ? table[market] : undefined;
}

/** The calendar day an instant falls on in a zone, as `YYYY-MM-DD`. A zone that will not parse is the market's. */
export function localDayOf(
  at: number,
  zone: string | undefined,
  market: string
) {
  const fallback = referenceZoneOf(referenceZones, market) ?? "UTC";
  for (const candidate of [zone, fallback, "UTC"]) {
    if (candidate === undefined) continue;
    try {
      // en-CA writes a date as YYYY-MM-DD.
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: candidate,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(at);
    } catch {
      // Not a zone this runtime knows: the next one.
    }
  }
  return new Date(at).toISOString().slice(0, 10);
}

/** Whole days from one `YYYY-MM-DD` to another. */
function daysBetween(from: string, to: string) {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000
  );
}

/** One identity's running state, as `usage_accounts` holds it. */
export interface AccountState {
  readonly signedUpAt: number;
  readonly signupDay: string;
  readonly lastActiveAt?: number | undefined;
  readonly lastActiveDay?: string | undefined;
  readonly lastMomentAt?: number | undefined;
  readonly sessionStartedAt?: number | undefined;
  readonly sessionEvents: number;
  readonly sessionEngaged: boolean;
  readonly lastCountedMinute?: number | undefined;
  readonly activatedAt?: number | undefined;
  readonly firstValueKind?: string | undefined;
  readonly firstValueMs?: number | undefined;
  readonly firstBubbleMs?: number | undefined;
  readonly firstAskMs?: number | undefined;
  readonly activeDayBits: bigint;
  readonly activeWeekBits: bigint;
  readonly activeMonthBits: bigint;
}

/** What one event adds, the same to the lifetime totals and to the day it lands on. */
export interface UsageDelta {
  activeDays: number;
  sessions: number;
  engagedSessions: number;
  sessionMs: number;
  activeMinutes: number;
  agentMs: number;
  turns: number;
  failedTurns: number;
  bubblesOut: number;
  valueEvents: number;
  approvalsAsked: number;
  approvalsGranted: number;
  approvalsDenied: number;
  proactiveReceived: number;
  proactiveAnswered: number;
  browserMs: number;
  inboundByKind: Record<string, number>;
  toolCallsByFamily: Record<
    string,
    { ok: number; failed: number; denied: number }
  >;
  tasksByKind: Record<string, { started: number; done: number }>;
  valueByFamily: Record<string, number>;
}

export function emptyDelta(): UsageDelta {
  return {
    activeDays: 0,
    sessions: 0,
    engagedSessions: 0,
    sessionMs: 0,
    activeMinutes: 0,
    agentMs: 0,
    turns: 0,
    failedTurns: 0,
    bubblesOut: 0,
    valueEvents: 0,
    approvalsAsked: 0,
    approvalsGranted: 0,
    approvalsDenied: 0,
    proactiveReceived: 0,
    proactiveAnswered: 0,
    browserMs: 0,
    inboundByKind: {},
    toolCallsByFamily: {},
    tasksByKind: {},
    valueByFamily: {},
  };
}

/** Something one identity did or had done for it. Every field is a code, a count or a duration. */
export type UsageEvent =
  | {
      readonly type: "inbound";
      readonly at: number;
      readonly kind: InboundKind;
      /** Their own local day, worked out at the door from their zone. */
      readonly day: string;
    }
  | {
      readonly type: "turn";
      readonly at: number;
      readonly failed: boolean;
      readonly bubbles: number;
      /** Webhook to delivered, for the speed they saw. */
      readonly deliveredMs?: number | undefined;
    }
  | {
      readonly type: "tool";
      readonly at: number;
      readonly family: string;
      readonly outcome: "ok" | "failed" | "denied";
      /** A finished call to a tool whose row says it is a job done. */
      readonly value: boolean;
    }
  | {
      readonly type: "task";
      readonly at: number;
      readonly kind: string;
      readonly phase: "started" | "done" | "ended";
      /** The wall time of a task that ended, which is their agent minutes. */
      readonly wallMs?: number | undefined;
    }
  | {
      readonly type: "approval";
      readonly at: number;
      readonly outcome: "asked" | "granted" | "denied";
    }
  | {
      readonly type: "proactive";
      readonly at: number;
      readonly phase: "received" | "answered";
    }
  | {
      readonly type: "onboarding";
      readonly at: number;
      readonly mark: "first_bubble" | "first_ask";
    }
  | { readonly type: "browser"; readonly at: number; readonly ms: number }
  | {
      /** Bubbles of ours that landed: each reply can be several. */
      readonly type: "bubbles";
      readonly at: number;
      readonly count: number;
    };

function addTo(map: Record<string, number>, key: string, by = 1) {
  map[key] = (map[key] ?? 0) + by;
}

function bitFor(index: number) {
  return index >= 0 && index < 63 ? 1n << BigInt(index) : 0n;
}

/** A value event: counted, and the first one activates the account and may engage a session. */
function noteValue(
  state: AccountState,
  delta: UsageDelta,
  family: string,
  at: number
): AccountState {
  delta.valueEvents += 1;
  addTo(delta.valueByFamily, family);
  let next = state;
  if (state.activatedAt === undefined) {
    next = {
      ...next,
      activatedAt: at,
      firstValueKind: family,
      firstValueMs: Math.max(0, at - state.signedUpAt),
    };
  }
  if (!state.sessionEngaged && state.sessionStartedAt !== undefined) {
    delta.engagedSessions += 1;
    next = { ...next, sessionEngaged: true };
  }
  return next;
}

/** What one event does to one identity: its new state, what it adds, and the day it lands on. */
export interface UsageStep {
  readonly state: AccountState;
  readonly delta: UsageDelta;
  readonly day: string;
  /** A reply's delivered time, for the day's histogram of the speed they saw. */
  readonly deliveredMs?: number | undefined;
}

/**
 * One event against one identity's state: its new state, what it adds, and the local day it
 * lands on. An inbound message is what makes them active; everything else lands on the day of
 * their last active event, so no other clock decides a day.
 */
export function stepUsage(state: AccountState, event: UsageEvent): UsageStep {
  const delta = emptyDelta();
  const day = state.lastActiveDay ?? state.signupDay;
  switch (event.type) {
    case "inbound": {
      let next: AccountState = state;
      const ended =
        state.lastMomentAt === undefined ||
        event.at - state.lastMomentAt > sessionGapMs;
      if (ended) {
        delta.sessions += 1;
        next = {
          ...next,
          sessionStartedAt: event.at,
          sessionEvents: 1,
          sessionEngaged: false,
        };
      } else {
        delta.sessionMs += Math.max(
          0,
          event.at - (state.lastMomentAt ?? event.at)
        );
        const events = state.sessionEvents + 1;
        next = { ...next, sessionEvents: events };
        // Two active events make a session engaged, once.
        if (events >= 2 && !state.sessionEngaged) {
          delta.engagedSessions += 1;
          next = { ...next, sessionEngaged: true };
        }
      }
      const minute = Math.floor(event.at / 60_000);
      if (minute !== state.lastCountedMinute) delta.activeMinutes += 1;
      let { activeDayBits, activeWeekBits, activeMonthBits } = state;
      if (event.day !== state.lastActiveDay) {
        delta.activeDays += 1;
        const since = daysBetween(state.signupDay, event.day);
        activeDayBits |= bitFor(since);
        activeWeekBits |= bitFor(Math.floor(since / 7));
        activeMonthBits |= bitFor(Math.floor(since / 28));
      }
      addTo(delta.inboundByKind, event.kind);
      return {
        state: {
          ...next,
          lastActiveAt: event.at,
          lastActiveDay: event.day,
          lastMomentAt: Math.max(state.lastMomentAt ?? event.at, event.at),
          lastCountedMinute: minute,
          activeDayBits,
          activeWeekBits,
          activeMonthBits,
        },
        delta,
        day: event.day,
      };
    }
    case "turn": {
      delta.turns += 1;
      if (event.failed) delta.failedTurns += 1;
      delta.bubblesOut += event.bubbles;
      // Our reply arriving is where a one-message session ends: it lasts as long as the reply took.
      const last = state.lastMomentAt ?? event.at;
      const within = event.at - last <= sessionGapMs;
      if (within && event.at > last) delta.sessionMs += event.at - last;
      return {
        state: {
          ...state,
          lastMomentAt: within ? Math.max(last, event.at) : state.lastMomentAt,
        },
        delta,
        day,
        deliveredMs: event.deliveredMs,
      };
    }
    case "tool": {
      const counts = delta.toolCallsByFamily[event.family] ?? {
        ok: 0,
        failed: 0,
        denied: 0,
      };
      counts[event.outcome] += 1;
      delta.toolCallsByFamily[event.family] = counts;
      const next =
        event.outcome === "ok" && event.value
          ? noteValue(state, delta, event.family, event.at)
          : state;
      return { state: next, delta, day };
    }
    case "task": {
      const counts = delta.tasksByKind[event.kind] ?? { started: 0, done: 0 };
      if (event.phase === "started") counts.started += 1;
      if (event.phase === "done") counts.done += 1;
      delta.tasksByKind[event.kind] = counts;
      if (event.wallMs !== undefined) delta.agentMs += event.wallMs;
      // A background task that ended done is a job done for them.
      const next =
        event.phase === "done"
          ? noteValue(state, delta, "tasks", event.at)
          : state;
      return { state: next, delta, day };
    }
    case "approval": {
      if (event.outcome === "asked") delta.approvalsAsked += 1;
      if (event.outcome === "granted") delta.approvalsGranted += 1;
      if (event.outcome === "denied") delta.approvalsDenied += 1;
      return { state, delta, day };
    }
    case "proactive": {
      if (event.phase === "received") delta.proactiveReceived += 1;
      else delta.proactiveAnswered += 1;
      return { state, delta, day };
    }
    case "onboarding": {
      const since = Math.max(0, event.at - state.signedUpAt);
      const next =
        event.mark === "first_bubble"
          ? { ...state, firstBubbleMs: state.firstBubbleMs ?? since }
          : { ...state, firstAskMs: state.firstAskMs ?? since };
      return { state: next, delta, day };
    }
    case "browser": {
      delta.browserMs += Math.max(0, event.ms);
      return { state, delta, day };
    }
    default: {
      // What is left is our bubbles that landed.
      delta.bubblesOut += Math.max(0, event.count);
      return { state, delta, day };
    }
  }
}

/** Two deltas as one, so a batch writes each row once. */
export function addDeltas(a: UsageDelta, b: UsageDelta): UsageDelta {
  const sum = emptyDelta();
  for (const key of [
    "activeDays",
    "sessions",
    "engagedSessions",
    "sessionMs",
    "activeMinutes",
    "agentMs",
    "turns",
    "failedTurns",
    "bubblesOut",
    "valueEvents",
    "approvalsAsked",
    "approvalsGranted",
    "approvalsDenied",
    "proactiveReceived",
    "proactiveAnswered",
    "browserMs",
  ] as const) {
    sum[key] = a[key] + b[key];
  }
  for (const map of [a.inboundByKind, b.inboundByKind]) {
    for (const [key, value] of Object.entries(map)) {
      addTo(sum.inboundByKind, key, value);
    }
  }
  for (const map of [a.valueByFamily, b.valueByFamily]) {
    for (const [key, value] of Object.entries(map)) {
      addTo(sum.valueByFamily, key, value);
    }
  }
  for (const map of [a.toolCallsByFamily, b.toolCallsByFamily]) {
    for (const [key, value] of Object.entries(map)) {
      const counts = sum.toolCallsByFamily[key] ?? {
        ok: 0,
        failed: 0,
        denied: 0,
      };
      counts.ok += value.ok;
      counts.failed += value.failed;
      counts.denied += value.denied;
      sum.toolCallsByFamily[key] = counts;
    }
  }
  for (const map of [a.tasksByKind, b.tasksByKind]) {
    for (const [key, value] of Object.entries(map)) {
      const counts = sum.tasksByKind[key] ?? { started: 0, done: 0 };
      counts.started += value.started;
      counts.done += value.done;
      sum.tasksByKind[key] = counts;
    }
  }
  return sum;
}
