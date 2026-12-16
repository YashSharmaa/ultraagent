import { describe, expect, it } from "vitest";
import {
  closeAfterMs,
  componentState,
  failingSince,
  incidentStep,
  openAfterMs,
  probeSlowMs,
  severityOfCalls,
  severityOfProbe,
  statusComponents,
  componentSources,
  uptimeBars,
} from "../model";
import { componentNames, statusComponentNamesSchema } from "../copy";
import { sloTargets } from "../../telemetry/slo";
import type { CheckSeverity, OpenIncident, StatusCheck } from "../model";

const start = Date.parse("2026-11-08T10:00:00Z");
const minute = 60_000;

const healthyAt = (at: number): StatusCheck => ({
  component: "telegram",
  at,
  severity: "ok",
  code: "calls_ok",
});

/** A check a minute, from the start, with these severities. */
function run(severities: readonly CheckSeverity[]): StatusCheck[] {
  return severities.map((severity, at) => ({
    component: "telegram",
    at: start + at * minute,
    severity,
    code: severity === "ok" ? "calls_ok" : "failing_calls",
  }));
}

describe("an incident our own checks open and close", () => {
  it("opens as investigating only once a check has failed for five minutes without a break", () => {
    const four = run(["ok", "down", "down", "down", "down"]);
    expect(
      incidentStep({ checks: four, open: undefined, now: start + 4 * minute })
    ).toEqual({ kind: "none" });
    const five = run(["ok", "down", "down", "down", "down", "down", "down"]);
    expect(
      incidentStep({ checks: five, open: undefined, now: start + 6 * minute })
    ).toEqual({ kind: "open", impact: "major_outage", since: start + minute });
  });

  it("does not open on a run broken by one healthy check", () => {
    const broken = run(["down", "down", "down", "ok", "down", "down", "down"]);
    expect(
      incidentStep({ checks: broken, open: undefined, now: start + 6 * minute })
    ).toEqual({ kind: "none" });
  });

  it("walks investigating, monitoring and resolved on a fake clock", () => {
    let checks = run(Array.from({ length: 6 }, () => "partial" as const));
    let now = start + 5 * minute;
    const opened = incidentStep({ checks, open: undefined, now });
    expect(opened).toMatchObject({ kind: "open", impact: "partial_outage" });
    expect(now - (failingSince(checks) ?? now)).toBeGreaterThanOrEqual(
      openAfterMs
    );

    let open: OpenIncident = {
      id: "incident-1",
      status: "investigating",
      automatic: true,
      touched: false,
      movedAt: now,
    };
    // It comes back: monitoring at once, never resolved at once.
    now += minute;
    checks = [...checks, healthyAt(now)];
    const recovered = incidentStep({ checks, open, now });
    expect(recovered).toEqual({
      kind: "move",
      id: "incident-1",
      to: "monitoring",
      reason: "recovered",
    });
    open = { ...open, status: "monitoring", movedAt: now };

    // Healthy, a check a minute, until just short of 30 minutes: still monitoring.
    for (let step = 1; step < closeAfterMs / minute; step += 1) {
      now += minute;
      checks = [...checks, healthyAt(now)];
      expect(incidentStep({ checks, open, now })).toEqual({ kind: "none" });
    }
    now += minute;
    checks = [...checks, healthyAt(now)];
    expect(incidentStep({ checks, open, now })).toEqual({
      kind: "move",
      id: "incident-1",
      to: "resolved",
      reason: "held_healthy",
    });
  });

  it("goes back to investigating when it fails again while monitoring", () => {
    const checks = run(["ok", "ok", "down"]);
    const open: OpenIncident = {
      id: "incident-2",
      status: "monitoring",
      automatic: true,
      touched: false,
      movedAt: start,
    };
    expect(incidentStep({ checks, open, now: start + 2 * minute })).toEqual({
      kind: "move",
      id: "incident-2",
      to: "investigating",
      reason: "failing_again",
    });
  });

  it("leaves one a person has posted on for a person to close", () => {
    const checks = run(Array.from({ length: 40 }, () => "ok" as const));
    const open: OpenIncident = {
      id: "incident-3",
      status: "monitoring",
      automatic: true,
      touched: true,
      movedAt: start,
    };
    expect(incidentStep({ checks, open, now: start + 39 * minute })).toEqual({
      kind: "none",
    });
  });

  it("does nothing on checks that stopped, either way", () => {
    const checks = run(Array.from({ length: 10 }, () => "down" as const));
    expect(
      incidentStep({ checks, open: undefined, now: start + 30 * minute })
    ).toEqual({ kind: "none" });
  });
});

describe("what the page says a component is", () => {
  it("says outage only once a failure has lasted, and degraded before that", () => {
    expect(componentState(run(["ok", "down"]), start + minute)).toBe(
      "degraded_performance"
    );
    expect(
      componentState(
        run(["down", "down", "down", "down", "down", "down"]),
        start + 5 * minute
      )
    ).toBe("major_outage");
    expect(
      componentState(
        run(["partial", "partial", "partial", "partial", "partial", "partial"]),
        start + 5 * minute
      )
    ).toBe("partial_outage");
    expect(componentState(run(["down", "ok"]), start + minute)).toBe(
      "operational"
    );
  });

  it("says it is not checked recently when the newest check is stale, never that it works (cold audit 124)", () => {
    // A "down" check four minutes old: the checker itself has stopped, so nothing is known of now.
    expect(componentState(run(["down"]), start + 4 * minute)).toBe("unknown");
    expect(componentState(run(["ok"]), start + 4 * minute)).toBe("unknown");
    expect(componentState([], start)).toBe("unknown");
  });
});

describe("a check from our own calls", () => {
  it("reads failures by share, and no traffic as no fault", () => {
    expect(severityOfCalls({ available: true, calls: 0, failures: 0 })).toEqual(
      { severity: "ok", code: "no_traffic" }
    );
    expect(
      severityOfCalls({ available: true, calls: 4, failures: 2 }).severity
    ).toBe("down");
    expect(
      severityOfCalls({ available: true, calls: 4, failures: 1 }).severity
    ).toBe("partial");
    expect(
      severityOfCalls({ available: true, calls: 10, failures: 1 }).severity
    ).toBe("degraded");
    expect(
      severityOfCalls({ available: true, calls: 2, failures: 2 }).severity
    ).toBe("degraded");
    expect(
      severityOfCalls({ available: false, calls: 9, failures: 0 })
    ).toEqual({ severity: "down", code: "unavailable" });
  });
});

describe("90 days of bars", () => {
  it("has a bar per day, marks a day with no checks as unknown, and never rounds up to 100", () => {
    const now = Date.parse("2026-11-08T12:00:00Z");
    const { bars, uptime } = uptimeBars(
      [
        { day: "2026-11-08", checks: 10_000, failed: 1, worst: "down" },
        { day: "2026-11-07", checks: 1440, failed: 0, worst: "ok" },
      ],
      now
    );
    expect(bars).toHaveLength(90);
    expect(bars.at(-1)).toEqual({
      day: "2026-11-08",
      uptime: 99.99,
      worst: "down",
    });
    expect(bars.at(-2)?.uptime).toBe(100);
    expect(bars[0]).toEqual({ day: "2026-08-11", uptime: null, worst: null });
    expect(uptime).toBe(99.99);
  });
});

describe("the components and the probe (KI1)", () => {
  it("lists reactions, tasks, email, calendar, voice, files and sign-up, each with its evidence", () => {
    expect(statusComponents).toEqual(
      expect.arrayContaining([
        "reactions",
        "tasks",
        "email",
        "calendar",
        "voice",
        "files",
        "signup",
      ])
    );
    expect(componentSources.reactions).toMatchObject({ span: "ack.react" });
    expect(componentSources.tasks).toMatchObject({ span: "job.background" });
    expect(componentSources.email.port).toBe("mail");
    expect(componentSources.calendar.port).toBe("calendar");
    expect(componentSources.signup.probe).toBe("signup");
  });

  it("names every component, even one the plane does not list yet, and keeps what it does", () => {
    const names = componentNames({ components: { models: "Our models" } });
    expect(names.models).toBe("Our models");
    expect(names.reactions).toBe("Reactions");
    for (const component of statusComponents) {
      expect(names[component].length).toBeGreaterThan(0);
    }
    expect(Object.keys(statusComponentNamesSchema.shape).toSorted()).toEqual(
      [...statusComponents].toSorted()
    );
  });

  it("reads a probe: a wrong answer is down at once, a slow one degraded", () => {
    expect(severityOfProbe({ ok: true, ms: 40 })).toEqual({
      severity: "ok",
      code: "probe_ok",
    });
    expect(severityOfProbe({ ok: true, ms: probeSlowMs + 1 })).toEqual({
      severity: "degraded",
      code: "probe_slow",
    });
    expect(severityOfProbe({ ok: false, ms: 10 })).toEqual({
      severity: "down",
      code: "probe_failed",
    });
    // The slow line is the reply target's own, so the two cannot drift apart.
    expect(
      sloTargets.find((target) => target.id === "tool_free_reply")?.targetP50
    ).toBe(probeSlowMs);
  });
});
