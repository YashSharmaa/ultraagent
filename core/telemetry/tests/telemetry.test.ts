import { describe, expect, it } from "vitest";
import {
  bytesBucket,
  errorTagOf,
  isTelemetryCode,
  itemsBucket,
  sanitizeAttributes,
  sanitizeLabels,
} from "../sanitize";
import {
  countsAgainstCeiling,
  decideSpend,
  degradedRoute,
  describeSpend,
  spendWindowEnd,
  spendWindowStart,
} from "../spend";
import { noResponseReason } from "../../ports/common";
import { crisisReport, crisisStateKey } from "../crisis";
import { sloTargets, sloVerdict } from "../slo";
import {
  rootSpanIdOf,
  stageSpansOf,
  turnKindOf,
  turnMetricsOf,
} from "../trace";

const beside = (metrics: ReturnType<typeof turnMetricsOf>) =>
  metrics.find(({ name }) => name === "turn.delivered_beside_tools")?.value;

describe("what can leave as an attribute", () => {
  it("keeps a closed name with a code, a number or a boolean", () => {
    expect(
      sanitizeAttributes({ market: "us", input_tokens: 12, tainted: false })
    ).toEqual({
      clean: { market: "us", input_tokens: 12, tainted: false },
      unknownNames: 0,
      suspectValues: 0,
    });
  });

  it("drops and counts a name that is not on the list", () => {
    expect(
      sanitizeAttributes({
        prompt: "x",
        "gen_ai.input.messages": "y",
        user_id: "z",
      })
    ).toEqual({ clean: {}, unknownNames: 3, suspectValues: 0 });
  });

  it.each([
    ["a sentence", "tell me about my divorce"],
    ["a URL", "https://clinic.example/oncology"],
    ["a phone number", "+12025550123"],
    ["an email", "a@b.c"],
    ["a card", "4242 4242 4242 4242"],
    ["an empty string", ""],
    ["an object", { text: "x" }],
    ["an array", ["x"]],
    ["infinity", Number.POSITIVE_INFINITY],
    ["not a number", Number.NaN],
    ["null", null],
  ])("drops and counts %s", (_what, value) => {
    expect(sanitizeAttributes({ model: value })).toEqual({
      clean: {},
      unknownNames: 0,
      suspectValues: 1,
    });
  });

  it("a label is stricter: a number is not a label", () => {
    expect(sanitizeLabels({ market: "us", adapter: 7, user: "a" })).toEqual({
      clean: { market: "us" },
      unknownNames: 1,
      suspectValues: 1,
    });
  });

  it("no span name, no subject, no text can be a label", () => {
    for (const name of ["user", "subject", "text", "query", "phone", "email"]) {
      expect(sanitizeLabels({ [name]: "x" }).unknownNames).toBe(1);
    }
  });
});

describe("an error", () => {
  it("is its closed code, and its message never leaves", () => {
    const failure = Object.assign(new Error("Paris is lovely, Mum"), {
      code: "vendor.refused",
    });
    expect(errorTagOf(failure)).toBe("vendor.refused");
  });

  it("with a code that has words in it falls back to its name", () => {
    const failure = Object.assign(new TypeError("words"), {
      code: "two words",
    });
    expect(errorTagOf(failure)).toBe("TypeError");
  });

  it("that is not an error at all says so", () => {
    expect(errorTagOf("anything")).toBe("unexpected");
    expect(isTelemetryCode("two words")).toBe(false);
  });
});

describe("sizes", () => {
  it("are orders of magnitude, so a size is no fingerprint", () => {
    expect(
      [0, 1023, 1024, 1024 * 1024, 10 * 1024 * 1024].map(bytesBucket)
    ).toEqual(["lt_1k", "lt_1k", "lt_1m", "lt_10m", "ge_10m"]);
    expect([0, 1, 10, 11, 100, 101].map(itemsBucket)).toEqual([
      "0",
      "1_10",
      "1_10",
      "11_100",
      "11_100",
      "gt_100",
    ]);
  });
});

describe("spend", () => {
  const config = {
    ceilingMicros: 100_000,
    window: "day" as const,
    degradeAt: 0.8,
    degradeRoutes: { reply: "memory" as const },
    unknownCallMicros: 5000,
  };

  it("has nothing to say to a market with no ceiling", () => {
    expect(
      decideSpend({ knownMicros: 10 ** 12, unknownCalls: 10 ** 6 }, undefined)
    ).toBe("ok");
  });

  it.each([
    [0, 0, "ok"],
    [79_999, 0, "ok"],
    [80_000, 0, "degrade"],
    [99_999, 0, "degrade"],
    [100_000, 0, "ceiling"],
    [5000_000, 0, "ceiling"],
  ])("%i known and %i unknown is %s", (knownMicros, unknownCalls, state) => {
    expect(decideSpend({ knownMicros, unknownCalls }, config)).toBe(state);
  });

  it("counts an unknown call at the market's figure, never as nothing", () => {
    expect(decideSpend({ knownMicros: 0, unknownCalls: 16 }, config)).toBe(
      "degrade"
    );
    expect(decideSpend({ knownMicros: 0, unknownCalls: 20 }, config)).toBe(
      "ceiling"
    );
  });

  it("starts a window in UTC, by the day or by the month", () => {
    const at = Date.parse("2026-11-05T23:59:59Z");
    expect(new Date(spendWindowStart(at, "day")).toISOString()).toBe(
      "2026-11-05T00:00:00.000Z"
    );
    expect(new Date(spendWindowStart(at, "month")).toISOString()).toBe(
      "2026-11-01T00:00:00.000Z"
    );
  });

  it("moves a route only where the market says", () => {
    expect(degradedRoute("reply", config)).toBe("memory");
    expect(degradedRoute("coordinator", config)).toBe("coordinator");
    expect(degradedRoute("reply", undefined)).toBe("reply");
  });

  it("calls a total with unknowns in it a floor", () => {
    expect(describeSpend({ knownMicros: 1_500_000, unknownCalls: 0 })).toBe(
      "$1.5000"
    );
    expect(describeSpend({ knownMicros: 1_500_000, unknownCalls: 2 })).toBe(
      "at least $1.5000, plus 2 calls of unknown cost"
    );
  });
});

describe("crisis counts", () => {
  it.each([
    ["CA", "CA"],
    ["ca", "CA"],
    ["US-CA", "CA"],
    [" wa ", "WA"],
    ["DC", "DC"],
    ["ZZ", "unknown"],
    ["", "unknown"],
    [undefined, "unknown"],
    ["my friend in Ohio", "unknown"],
  ])("%s counts as %s, and nobody is lost", (given, expected) => {
    expect(crisisStateKey(given)).toBe(expected);
  });

  it("adds up, in a stable order, with nothing else in it", () => {
    expect(
      crisisReport([
        { state: "WA", referrals: 1 },
        { state: "CA", referrals: 2 },
        { state: "CA", referrals: 3 },
      ])
    ).toEqual([
      { state: "CA", referrals: 5 },
      { state: "WA", referrals: 1 },
    ]);
  });
});

function byId(id: string) {
  const target = sloTargets.find((candidate) => candidate.id === id);
  if (!target) throw new Error(`No target ${id}.`);
  return target;
}

describe("the speed targets", () => {
  it("are section 6's numbers", () => {
    expect(byId("typing").targetP50).toBe(150);
    expect(byId("reaction").targetP50).toBe(500);
    expect(byId("tool_free_reply").targetP50).toBe(2000);
    expect(byId("voice_reply").targetP50).toBe(3500);
    expect(byId("one_tool_reply").targetP50).toBe(5000);
    expect(byId("background_silence").targetP50).toBe(60);
  });

  it("no samples is not a pass", () => {
    expect(sloVerdict(byId("typing"), { count: 0, p50: undefined })).toBe(
      "no_data"
    );
    expect(sloVerdict(byId("typing"), { count: 1, p50: 150 })).toBe("met");
    expect(sloVerdict(byId("typing"), { count: 1, p50: 151 })).toBe("missed");
  });
});

describe("a trace", () => {
  it("has a root every process can name", () => {
    const trace = `${"a".repeat(16)}${"b".repeat(16)}`;
    expect(rootSpanIdOf(trace)).toBe("b".repeat(16));
  });

  it("turns recorded times into spans, and a stage never reached has nothing to say", () => {
    expect(
      stageSpansOf({ burst_started: 100, burst_closed: 450, dispatched: 500 })
    ).toEqual([
      { name: "burst.wait", stage: "window", startedAt: 100, durationMs: 350 },
    ]);
    expect(stageSpansOf({ burst_started: 500, burst_closed: 100 })).toEqual([]);
  });

  it("turns them into section 6's numbers, measured from the webhook", () => {
    const metrics = turnMetricsOf({
      stages: {
        webhook: 1000,
        typing: 1100,
        eve_first_text: 1500,
        delivered: 2500,
        model_first_text: 1400,
      },
      kind: "tool_free",
      labels: { market: "us" },
    });
    const value = (name: string) =>
      metrics.find((metric) => metric.name === name);
    expect(value("presence.latency")?.value).toBe(100);
    // What the framework took, which is what a person could have seen.
    expect(value("turn.ttft")?.value).toBe(500);
    expect(value("turn.ttft")?.labels.kind).toBe("tool_free");
    expect(value("turn.delivered")?.value).toBe(1500);
    expect(value("reaction.latency")).toBeUndefined();
    expect(
      metrics
        .filter((metric) => metric.name === "turn.stage.duration")
        .map((metric) => metric.labels.stage)
    ).toEqual(["typing", "eve_first_text", "delivered", "model_first_text"]);
  });

  describe("a turn with a tool", () => {
    const stages = { webhook: 1000, delivered: 8564 };

    it("is measured against its target without the tool's own time", () => {
      const metrics = turnMetricsOf({
        stages,
        kind: "one_tool",
        labels: {},
        toolMs: 3589,
      });
      expect(beside(metrics)).toBe(3975);
      expect(metrics.find(({ name }) => name === "turn.delivered")?.value).toBe(
        7564
      );
    });

    it("counts a search done ahead of the model as the tool it is", () => {
      expect(
        beside(
          turnMetricsOf({
            stages: { ...stages, lookup_started: 1100, lookup_done: 4689 },
            kind: "one_tool",
            labels: {},
          })
        )
      ).toBe(3975);
    });

    it("has nothing to take out of a turn with no tool", () => {
      expect(
        beside(turnMetricsOf({ stages, kind: "tool_free", labels: {} }))
      ).toBeUndefined();
    });

    it("is what section 6's line reads, so the label says what it compares", () => {
      expect(byId("one_tool_reply").metric).toBe("turn.delivered_beside_tools");
      expect(byId("one_tool_reply").targetP50).toBe(5000);
    });
  });

  it("files a turn by what it did", () => {
    expect(turnKindOf({ toolCalls: 0, voice: false })).toBe("tool_free");
    expect(turnKindOf({ toolCalls: 0, voice: true })).toBe("voice");
    expect(turnKindOf({ toolCalls: 1, voice: false })).toBe("one_tool");
    expect(turnKindOf({ toolCalls: 1, voice: true })).toBe("one_tool");
    expect(turnKindOf({ toolCalls: 2, voice: false })).toBe("tools");
  });
});

describe("a spend window's end", () => {
  const at = Date.parse("2026-11-05T13:00:00Z");

  it("is the next day, or the next month, in UTC", () => {
    expect(new Date(spendWindowEnd(at, "day")).toISOString()).toBe(
      "2026-11-06T00:00:00.000Z"
    );
    expect(new Date(spendWindowEnd(at, "month")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z"
    );
    expect(
      new Date(
        spendWindowEnd(Date.parse("2026-12-31T23:00:00Z"), "day")
      ).toISOString()
    ).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("a call that came back with nothing", () => {
  it("does not count against the person, and anything else nobody could price does", () => {
    expect(countsAgainstCeiling(noResponseReason)).toBe(false);
    expect(countsAgainstCeiling("aborted")).toBe(true);
    expect(countsAgainstCeiling("first_output_timeout")).toBe(true);
    expect(countsAgainstCeiling("unpriced")).toBe(true);
    expect(countsAgainstCeiling(undefined)).toBe(true);
  });
});
