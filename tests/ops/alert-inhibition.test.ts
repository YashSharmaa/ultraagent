/**
 * Inhibition in its own scope, and a held-back page still owed (`TP-SCOPED-INHIBIT`,
 * telemetry-privacy I3, decision AA1): seven scripted timelines through the pure `evaluateAlerts`
 * with the shipped rules. The judge is deterministic, so one run each is the proof. The measure is
 * how many minutes an unrelated page goes unsaid: before this change, AL6 firing for any adapter
 * held back AL4, AL5, AL16 and AL18 everywhere until it cleared and then up to six hours more, and
 * an AL6 opened by a burst stays open until a founder runs `pnpm ctl`. The cap on how long a
 * cell-wide rule may be held back is the founders' to choose (consolidated plan, section 5), so it
 * stays as it was: held back while any AL6 fires.
 */
import { describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import { evaluateAlerts, pagesNow } from "@core/telemetry/alerts";
import type {
  AlertEvent,
  AlertMeasure,
  AlertState,
} from "@core/telemetry/alerts";

const minute = 60_000;
const start = Date.parse("2026-11-12T00:00:00Z");

/** Minute by minute from `start`, the shipped rules, every event kept with its minute. */
function walk(
  minutes: number,
  measuresAt: (index: number) => readonly AlertMeasure[]
) {
  let states: readonly AlertState[] = [];
  const events: AlertEvent[] = [];
  for (let index = 0; index < minutes; index += 1) {
    const result = evaluateAlerts({
      rules: alertRules,
      measures: measuresAt(index),
      states,
      now: start + index * minute,
    });
    states = result.states;
    events.push(...result.events);
  }
  return { states, events };
}

/** The minute a rule's page in a scope was first said, or undefined if it never was. */
function firstSaid(
  events: readonly AlertEvent[],
  rule: string,
  scope = "cell"
) {
  const said = events.find(
    (event) => event.rule === rule && event.scope === scope && pagesNow(event)
  );
  return said === undefined ? undefined : (said.at - start) / minute;
}

/** Our account refused at an adapter, an incident that only `pnpm ctl` closes. */
const refused = (adapter: string, open = true): AlertMeasure => ({
  rule: "AL6",
  scope: `adapter:${adapter}`,
  incidentOpen: open,
  unauthorized: 0,
});

/** An outage at a vendor: sixty errors where two is the hour's usual. */
const outage = (adapter: string): AlertMeasure => ({
  rule: "AL5",
  scope: `adapter:${adapter}`,
  errors: 60,
  calls: 100,
  baseline: 2,
  historyDays: 40,
});

/** One turn in five failing: past every burn-rate pair. */
const turnsFailing: AlertMeasure = {
  rule: "AL4",
  scope: "cell",
  objective: 0.99,
  windows: [5, 30, 60, 360, 4320].map((minutes) => ({
    minutes,
    good: 80,
    total: 100,
  })),
  brokenReplies: 0,
  traces: [],
};

/** Six of ten finished jobs failing: a chance of 0.00015 at the usual one in ten. */
const jobsFailing: AlertMeasure = {
  rule: "AL18",
  scope: "cell",
  failedJobs: 6,
  endedJobs: 10,
  traces: [],
};

describe("inhibition in its own scope, and a page held back still owed (TP-SCOPED-INHIBIT)", () => {
  it("1. AL6 on one adapter leaves another adapter's AL5 its page", () => {
    const { events } = walk(30, () => [refused("brave"), outage("openai")]);
    // 0 minutes unsaid: the outage pages the minute it starts.
    expect(firstSaid(events, "AL5", "adapter:openai")).toBe(0);
    expect(firstSaid(events, "AL6", "adapter:brave")).toBe(0);
  });

  it("2. AL6, then AL4 ten minutes later: the cascade stays held back, and says nothing each minute", () => {
    const { events } = walk(60, (index) => [
      refused("openai"),
      ...(index >= 10 ? [turnsFailing] : []),
    ]);
    expect(events.filter(pagesNow).map((event) => event.rule)).toEqual(["AL6"]);
    // It fired, and the history says so once, held back.
    expect(
      events
        .filter((event) => event.rule === "AL4")
        .map((event) => `${event.kind}:${String(event.inhibited)}`)
    ).toEqual(["fired:true"]);
  });

  it("3. a 24-hour account incident with AL4 from hour 3: held back while it lasts, said the minute it ends", () => {
    const { events } = walk(30 * 60, (index) => [
      refused("openai", index < 24 * 60),
      ...(index >= 3 * 60 ? [turnsFailing] : []),
    ]);
    const cleared = events.find(
      (event) => event.rule === "AL6" && event.kind === "cleared"
    );
    expect(cleared).toBeDefined();
    const clearedAt = ((cleared?.at ?? 0) - start) / minute;
    // Held back from hour 3 to the end, as the founders' cap leaves it, and then no six-hour tail:
    // before this change the first AL4 page came at hour 27, the next six-hourly repeat.
    expect(firstSaid(events, "AL4")).toBe(clearedAt);
    expect(clearedAt).toBe(24 * 60 + 5);
  });

  it("4. AL6 clears while AL4 still fires: a page within one minute", () => {
    const { events } = walk(180, (index) => [
      refused("openai", index < 60),
      ...(index >= 10 ? [turnsFailing] : []),
    ]);
    const cleared = events.find(
      (event) => event.rule === "AL6" && event.kind === "cleared"
    );
    const clearedAt = ((cleared?.at ?? 0) - start) / minute;
    const said = firstSaid(events, "AL4");
    expect(said).toBeDefined();
    expect((said ?? Infinity) - clearedAt).toBeLessThanOrEqual(1);
    // It is said as a page still firing, once.
    expect(
      events
        .filter((event) => event.rule === "AL4" && pagesNow(event))
        .map((event) => event.kind)
    ).toEqual(["repeated"]);
  });

  it("5. a 24-hour incident writes one event for each rule it holds back, and none a minute", () => {
    const { events } = walk(24 * 60, () => [
      refused("openai"),
      turnsFailing,
      jobsFailing,
      outage("openai"),
    ]);
    const held = events.filter((event) => event.inhibited);
    expect(
      held.map((event) => `${event.rule}:${event.kind}`).toSorted()
    ).toEqual(["AL18:fired", "AL4:fired", "AL5:fired"]);
    // AL6 itself pages, and says it again every six hours.
    expect(
      events.filter(pagesNow).map((event) => `${event.rule}:${event.kind}`)
    ).toEqual(["AL6:fired", "AL6:repeated", "AL6:repeated", "AL6:repeated"]);
  });

  it("6. two inhibitors at once: each adapter's own AL5 is said when its own account clears", () => {
    const { events } = walk(180, (index) => [
      refused("openai", index < 60),
      refused("brave", index < 120),
      outage("openai"),
      outage("typesafe"),
      turnsFailing,
    ]);
    const clearedAt = (adapter: string) => {
      const cleared = events.find(
        (event) =>
          event.rule === "AL6" &&
          event.kind === "cleared" &&
          event.scope === `adapter:${adapter}`
      );
      return ((cleared?.at ?? 0) - start) / minute;
    };
    // No account of its own refused: said at once.
    expect(firstSaid(events, "AL5", "adapter:typesafe")).toBe(0);
    // Its own account's incident holds it back, and only that one.
    expect(firstSaid(events, "AL5", "adapter:openai")).toBe(
      clearedAt("openai")
    );
    // A cell-wide rule waits for both.
    expect(firstSaid(events, "AL4")).toBe(clearedAt("brave"));
    expect(clearedAt("openai")).toBeLessThan(clearedAt("brave"));
  });

  it("7. a burst-opened AL6 nobody closes, then an unrelated outage 2 hours later: AL5 pages within a minute", () => {
    const outageAt = 2 * 60;
    const { events, states } = walk(26 * 60, (index) => [
      // Three `connector.unauthorized` from testers' lapsed tokens in a minute open the account's
      // incident, and from then on it is open: nobody runs `pnpm ctl`.
      index === 0
        ? {
            rule: "AL6",
            scope: "adapter:google-gmail",
            incidentOpen: false,
            unauthorized: 3,
          }
        : refused("google-gmail"),
      ...(index >= outageAt ? [outage("openai"), turnsFailing] : []),
    ]);
    // Before this change AL5 stayed silent for all 26 hours. Now: within one minute.
    const said = firstSaid(events, "AL5", "adapter:openai");
    expect(said).toBeDefined();
    expect((said ?? Infinity) - outageAt).toBeLessThanOrEqual(1);
    // The incident is still open, and the cell-wide AL4 still waits on it: that cap is the
    // founders' to set (section 5).
    expect(states.find((state) => state.rule === "AL6")?.firing).toBe("page");
    expect(firstSaid(events, "AL4")).toBeUndefined();
  });
});
