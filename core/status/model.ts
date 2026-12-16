/**
 * Our own status page, as pure decisions (decisions MS3 to MS6): which components there are, what
 * a run of checks says about each, when an incident opens by itself, how it moves on, and the
 * uptime a day of checks makes. Everything takes a clock from its caller, so a test can walk five
 * minutes in a line. The words a person reads are config's, in `copy.statusPage`.
 */
import { z } from "zod";
import type { PortId } from "../control-plane/types";

/** What the public page lists. A component is a part of the product, not a vendor. */
export const statusComponents = [
  "messaging",
  "telegram",
  "imessage",
  "reactions",
  "models",
  "tasks",
  "browser",
  "email",
  "calendar",
  "voice",
  "files",
  "payments",
  // A synthetic probe of the sign-up page, not traffic (decision KI1).
  "signup",
] as const;
export const statusComponentSchema = z.enum(statusComponents);
export type StatusComponent = z.infer<typeof statusComponentSchema>;

/**
 * Where each component's evidence comes from (MS3): the port, and the adapter where one adapter
 * is the component, whose calls our own telemetry saw, and whether having no adapter that may
 * serve it is an outage. A component nothing in the file can serve is not in service, so it is
 * neither checked nor listed: payments, off everywhere by default, do not show as down.
 */
export const componentSources: Readonly<
  Record<
    StatusComponent,
    {
      readonly port: PortId;
      readonly adapter?: string | undefined;
      /** Calls counted by this span's name rather than by the port. */
      readonly span?: string | undefined;
      /** A market feature that must be on somewhere for this to be in service. */
      readonly feature?: "payments" | undefined;
      /**
       * Checked by one of our own synthetic probes rather than by the calls traffic made (KI1):
       * in service only where the job has that probe, and its port says nothing about it.
       */
      readonly probe?: StatusProbe | undefined;
    }
  >
> = {
  messaging: { port: "channel", span: "turn" },
  telegram: { port: "channel", adapter: "telegram" },
  imessage: { port: "channel", adapter: "linq-imessage" },
  // The reaction that says a message landed (`ack.react` on the channel port).
  reactions: { port: "channel", span: "ack.react" },
  models: { port: "llm" },
  // Work that goes on after the reply: a background job's own span, served by the models.
  tasks: { port: "llm", span: "job.background" },
  browser: { port: "browser" },
  email: { port: "mail" },
  calendar: { port: "calendar" },
  voice: { port: "voice" },
  // The photos, voice notes and files people send, made readable (`media.normalize`).
  files: { port: "media" },
  payments: { port: "payments", feature: "payments" },
  signup: { port: "channel", probe: "signup" },
};

/** The synthetic probes the status job can run itself (KI1). */
const statusProbes = ["signup"] as const;
export type StatusProbe = (typeof statusProbes)[number];

/** What one synthetic probe saw: whether the page answered as it should, and how fast. */
export interface ProbeResult {
  readonly ok: boolean;
  readonly ms: number;
}

/**
 * A probe answer slower than this is degraded: the sign-up page is one HTML document with its
 * script and stylesheet inside, server-rendered with no data read, so a healthy one is tens of
 * milliseconds; two seconds is the reply target's own line (architecture section 6, the
 * `tool_free_reply` SLO), and a page slower than a whole reply is not healthy (KI1).
 */
export const probeSlowMs = 2000;

/**
 * What one synthetic probe says about its component (KI1): a wrong answer or none is down at
 * once, since a probe is a real request we made ourselves, not a share of someone's traffic; a
 * slow one is degraded. Down lasts as an outage only through MS4's five minutes, like any check.
 */
export function severityOfProbe(
  found: ProbeResult
): Pick<StatusCheck, "severity" | "code"> {
  if (!found.ok) return { severity: "down", code: "probe_failed" };
  if (found.ms > probeSlowMs) {
    return { severity: "degraded", code: "probe_slow" };
  }
  return { severity: "ok", code: "probe_ok" };
}

/** How far back one check looks at our own calls. */
export const callWindowMs = 3 * 60 * 1000;

/** What one check found. `partial` and `down` are failures; `degraded` is slow or patchy. */
const checkSeverities = ["ok", "degraded", "partial", "down"] as const;
export type CheckSeverity = (typeof checkSeverities)[number];

/**
 * A component's state as a status page names it. `unknown` is a component whose newest check is
 * older than `staleAfterMs`: the checker itself has stopped, so the page says nothing about now
 * (cold audit 124), never that it works.
 */
export type ComponentState =
  | "operational"
  | "unknown"
  | "degraded_performance"
  | "partial_outage"
  | "major_outage";

const incidentStatuses = [
  "investigating",
  "identified",
  "monitoring",
  "resolved",
] as const;
export const incidentStatusSchema = z.enum(incidentStatuses);
export type IncidentStatus = z.infer<typeof incidentStatusSchema>;

export interface StatusCheck {
  readonly component: StatusComponent;
  /** Epoch ms. */
  readonly at: number;
  readonly severity: CheckSeverity;
  /** A closed code for why, never words from a vendor. */
  readonly code: string;
}

/** A check fails for this long before an incident opens by itself (MS4). */
export const openAfterMs = 5 * 60 * 1000;
/** An incident nobody has touched closes by itself after this long healthy in monitoring (MS5). */
export const closeAfterMs = 30 * 60 * 1000;
/** A check older than this says nothing about now: the checker itself has stopped. */
export const staleAfterMs = 3 * 60 * 1000;

export function failed(severity: CheckSeverity) {
  return severity === "partial" || severity === "down";
}

/**
 * Since when this component has been failing without a break, from its checks newest first, or
 * undefined when its newest check passed. One healthy check ends a run.
 */
export function failingSince(checks: readonly StatusCheck[]) {
  let since: number | undefined;
  for (const check of checks.toSorted((one, other) => other.at - one.at)) {
    if (!failed(check.severity)) break;
    since = check.at;
  }
  return since;
}

/** Since when it has been healthy without a break, or undefined when its newest check failed. */
function healthySince(checks: readonly StatusCheck[]) {
  let since: number | undefined;
  for (const check of checks.toSorted((one, other) => other.at - one.at)) {
    if (failed(check.severity)) break;
    since = check.at;
  }
  return since;
}

/**
 * The state the page shows now. A failure says outage only once it has lasted as long as it takes
 * to open an incident, so one dropped check reads as degraded and not as an outage.
 */
export function componentState(
  checks: readonly StatusCheck[],
  now: number
): ComponentState {
  const newest = checks.toSorted((one, other) => other.at - one.at)[0];
  if (!newest || now - newest.at > staleAfterMs) return "unknown";
  const since = failingSince(checks);
  const lasting = since !== undefined && now - since >= openAfterMs;
  switch (newest.severity) {
    case "ok":
      return "operational";
    case "degraded":
      return "degraded_performance";
    case "partial":
      return lasting ? "partial_outage" : "degraded_performance";
    case "down":
      return lasting ? "major_outage" : "degraded_performance";
  }
  return "operational";
}

/** An incident as the decisions here need it. */
export interface OpenIncident {
  readonly id: string;
  readonly status: Exclude<IncidentStatus, "resolved">;
  /** Opened by our own checks, not by a person. */
  readonly automatic: boolean;
  /** A person has posted on it, so only a person closes it. */
  readonly touched: boolean;
  /** When it last moved, epoch ms. */
  readonly movedAt: number;
}

/** What one component's checks mean for its incident, if anything. */
export type IncidentStep =
  | { readonly kind: "none" }
  | {
      readonly kind: "open";
      readonly impact: "partial_outage" | "major_outage";
      readonly since: number;
    }
  | {
      readonly kind: "move";
      readonly id: string;
      readonly to: IncidentStatus;
      readonly reason: "recovered" | "failing_again" | "held_healthy";
    };

/**
 * One step for one component (MS4, MS5): open an incident as investigating once its checks have
 * failed for five minutes without a break; say monitoring when they pass again; go back to
 * investigating if they fail again while monitoring; and close an automatic incident nobody has
 * posted on once it has stayed healthy for 30 minutes. One a person has posted on is theirs to
 * close. Nothing here acts on a stale run: a checker that stopped proves nothing either way.
 */
export function incidentStep(input: {
  readonly checks: readonly StatusCheck[];
  readonly open: OpenIncident | undefined;
  readonly now: number;
}): IncidentStep {
  const { checks, open, now } = input;
  const newest = checks.toSorted((one, other) => other.at - one.at)[0];
  if (!newest || now - newest.at > staleAfterMs) return { kind: "none" };
  const failing = failingSince(checks);
  if (!open) {
    if (failing === undefined || now - failing < openAfterMs) {
      return { kind: "none" };
    }
    return {
      kind: "open",
      impact: newest.severity === "down" ? "major_outage" : "partial_outage",
      since: failing,
    };
  }
  if (failing !== undefined) {
    return open.status === "monitoring"
      ? {
          kind: "move",
          id: open.id,
          to: "investigating",
          reason: "failing_again",
        }
      : { kind: "none" };
  }
  if (open.status !== "monitoring") {
    return { kind: "move", id: open.id, to: "monitoring", reason: "recovered" };
  }
  const healthy = healthySince(checks) ?? now;
  if (
    open.automatic &&
    !open.touched &&
    now - Math.max(healthy, open.movedAt) >= closeAfterMs
  ) {
    return {
      kind: "move",
      id: open.id,
      to: "resolved",
      reason: "held_healthy",
    };
  }
  return { kind: "none" };
}

/** The ways an incident may move. Resolved is the end, and nothing reopens one. */
export function canMove(from: IncidentStatus, to: IncidentStatus) {
  return from !== "resolved" && from !== to;
}

/** One day of checks, for a 90-day bar. */
export interface DayOfChecks {
  /** YYYY-MM-DD, in UTC. */
  readonly day: string;
  readonly checks: number;
  readonly failed: number;
  readonly worst: CheckSeverity;
}

export const uptimeDays = 90;

/**
 * The bars a page draws: one per day for 90 days, oldest first, with a day that had no checks
 * marked as having none rather than as up. The percentage counts only checks that ran.
 */
export function uptimeBars(days: readonly DayOfChecks[], now: number) {
  const byDay = new Map(days.map((day) => [day.day, day]));
  const today = Date.UTC(
    new Date(now).getUTCFullYear(),
    new Date(now).getUTCMonth(),
    new Date(now).getUTCDate()
  );
  const bars = Array.from({ length: uptimeDays }, (_, at) => {
    const day = new Date(today - (uptimeDays - 1 - at) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const held = byDay.get(day);
    return held && held.checks > 0
      ? {
          day,
          uptime: roundedShare(held.checks - held.failed, held.checks),
          worst: held.worst,
        }
      : { day, uptime: null, worst: null };
  });
  const counted = bars.flatMap((bar) => {
    const held = byDay.get(bar.day);
    return held && held.checks > 0 ? [held] : [];
  });
  const checks = counted.reduce((sum, day) => sum + day.checks, 0);
  const down = counted.reduce((sum, day) => sum + day.failed, 0);
  return {
    bars,
    uptime: checks === 0 ? null : roundedShare(checks - down, checks),
  };
}

/** A share as a percentage to two places, so 99.99 is not rounded up to 100. */
function roundedShare(part: number, whole: number) {
  return Math.floor((part / whole) * 10_000) / 100;
}

/**
 * What a run of calls says about a component (MS3): no adapter that may serve it is down whatever
 * the traffic; at least three calls in the window with half failing is down, a quarter partial,
 * one in ten degraded. No calls at all is no evidence of a fault, so it passes, and says so.
 */
export function severityOfCalls(input: {
  readonly available: boolean;
  readonly calls: number;
  readonly failures: number;
}): Pick<StatusCheck, "severity" | "code"> {
  if (!input.available) return { severity: "down", code: "unavailable" };
  if (input.calls === 0) return { severity: "ok", code: "no_traffic" };
  const share = input.failures / input.calls;
  if (input.calls >= 3 && share >= 0.5) {
    return { severity: "down", code: "failing_calls" };
  }
  if (input.calls >= 3 && share >= 0.25) {
    return { severity: "partial", code: "failing_calls" };
  }
  if (share >= 0.1) return { severity: "degraded", code: "some_failures" };
  return { severity: "ok", code: "calls_ok" };
}
