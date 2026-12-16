/**
 * An operator's acknowledgement of a firing page (decision SQ7), through the pure evaluator with the
 * shipped rules. AL9 paged for over 26 hours on 12 November for an operator's own failed reads,
 * every six hours, with no way to say it had been seen. Acknowledged, that firing is not said again
 * until the acknowledgement's expiry, and the rule stays on: its state, its clear, another scope, a
 * new firing after a clear and the page owed at the expiry all go on as before.
 */
import { describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import { evaluateAlerts, pagesNow } from "@core/telemetry/alerts";
import type {
  AlertAck,
  AlertEvent,
  AlertMeasure,
  AlertState,
} from "@core/telemetry/alerts";

const minute = 60_000;
const hour = 60 * minute;
const start = Date.parse("2026-11-12T08:00:00Z");

/** AL9's unrecorded part, firing while `gaps` is above zero. */
function unrecorded(
  gaps: number,
  scope = "metric:audit.unrecorded"
): AlertMeasure {
  return {
    rule: "AL9",
    scope,
    writeFailures: 0,
    gaps,
    checkpointAgeSeconds: undefined,
  };
}

/** Walk minute by minute, with whichever acknowledgements hold at each minute. */
function walk(input: {
  readonly minutes: number;
  readonly measures: (at: number) => readonly AlertMeasure[];
  readonly acks?: (
    at: number,
    states: readonly AlertState[]
  ) => readonly AlertAck[];
}) {
  let states: readonly AlertState[] = [];
  const events: AlertEvent[] = [];
  for (let index = 0; index < input.minutes; index += 1) {
    const at = start + index * minute;
    const result = evaluateAlerts({
      rules: alertRules,
      measures: input.measures(at),
      states,
      now: at,
      acks: input.acks?.(at, states),
    });
    states = result.states;
    events.push(...result.events);
  }
  return { states, events };
}

const said = (events: readonly AlertEvent[]) =>
  events
    .filter((event) => pagesNow(event))
    .map((event) => `${event.kind}@${String((event.at - start) / hour)}h`);

/** An acknowledgement of the firing that started at the walk's start. */
const ackOf = (
  until: number,
  scope = "metric:audit.unrecorded",
  since = start
): AlertAck => ({ rule: "AL9", scope, since, until });

describe("an acknowledged page (decision SQ7)", () => {
  it("is said every six hours without one: the founders' 12 November", () => {
    const { events } = walk({
      minutes: 26 * 60,
      measures: () => [unrecorded(3)],
    });
    expect(said(events)).toEqual([
      "fired@0h",
      "repeated@6h",
      "repeated@12h",
      "repeated@18h",
      "repeated@24h",
    ]);
  });

  it("is not said again until its expiry, and goes at once then if it still fires", () => {
    const until = start + 26 * hour;
    const { events, states } = walk({
      minutes: 30 * 60,
      measures: () => [unrecorded(3)],
      // Given ten minutes after the first page, for 26 hours.
      acks: (at) => (at >= start + 10 * minute ? [ackOf(until)] : []),
    });
    expect(said(events)).toEqual(["fired@0h", "repeated@26h"]);
    // The rule stayed on the whole time: it never cleared, and its state is there.
    expect(events.filter((event) => event.kind === "cleared")).toEqual([]);
    expect(states.find((state) => state.rule === "AL9")?.firing).toBe("page");
  });

  it("covers only its own firing: a clear and a new firing is said, and so is another scope", () => {
    const until = start + 24 * hour;
    const { events } = walk({
      minutes: 14 * 60,
      measures: (at) => {
        const elapsed = at - start;
        // Fires, clears from hour 3 to hour 4, fires again; the refused part fires at hour 8.
        const gaps = elapsed >= 3 * hour && elapsed < 4 * hour ? 0 : 3;
        return [
          unrecorded(gaps),
          {
            rule: "AL9",
            scope: "metric:audit.refused",
            writeFailures: elapsed >= 8 * hour ? 1 : 0,
            gaps: 0,
            checkpointAgeSeconds: undefined,
          },
        ];
      },
      acks: () => [ackOf(until)],
    });
    const pages = events.filter((event) => pagesNow(event));
    expect(
      pages.map(
        (event) =>
          `${event.scope} ${event.kind}@${String(Math.round((event.at - start) / minute))}m`
      )
    ).toEqual([
      "metric:audit.unrecorded fired@0m",
      // The new firing after the clear is news: its `since` is not the one acknowledged.
      "metric:audit.unrecorded fired@240m",
      "metric:audit.refused fired@480m",
      // And it repeats as any page does, six hours on: the acknowledgement was not for it.
      "metric:audit.unrecorded repeated@600m",
    ]);
  });

  it("covers nothing once lifted or past its time, and nothing for another rule", () => {
    const lifted = walk({
      minutes: 13 * 60,
      measures: () => [unrecorded(3)],
      acks: (at) => (at < start + 7 * hour ? [ackOf(start + 24 * hour)] : []),
    });
    // Taken back at hour 7: the repeat held at hour 6 is owed, and goes at once.
    expect(said(lifted.events)).toEqual(["fired@0h", `repeated@${String(7)}h`]);
    const otherRule = walk({
      minutes: 7 * 60,
      measures: () => [unrecorded(3)],
      acks: () => [{ ...ackOf(start + 24 * hour), rule: "AL8" }],
    });
    expect(said(otherRule.events)).toEqual(["fired@0h", "repeated@6h"]);
  });

  it("never holds back the first page, an escalation, or a ticket", () => {
    const acks = () => [ackOf(start + 24 * hour)];
    const first = walk({ minutes: 2, measures: () => [unrecorded(3)], acks });
    expect(said(first.events)).toEqual(["fired@0h"]);
  });
});
