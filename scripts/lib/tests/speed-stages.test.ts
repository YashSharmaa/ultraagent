/**
 * The speed lane's reading of a turn's marks (fix-list F14, reply speed; plan d4 section 2, builder
 * d4a; decisions BOA1 to BOA4). Made-up rows only: epoch times and closed tags, never words.
 */
import { describe, expect, it } from "vitest";
import {
  combinedCertificate,
  counterfactualFirstBubble,
  firstBubbleCertificate,
  foundersSwitchesFrom,
  inTurn,
  machineCheck,
  madeUpMemory,
  othersOf,
  istHour,
  pinnedByDraw,
  sentinelCandidates,
  sentinelMix,
  triageParts,
  triagePartsTable,
  foundersStanding,
  ownMemoryHost,
  channelTripFrom,
  throughChannelTrip,
  peoplePlan,
  plainSpans,
  plainTurnRecord,
  shownSpread,
  slowAgainstFast,
  spanOf,
  stageTable,
  tapbackReading,
  turnPathOf,
  turnsPerPersonCap,
  laneArm,
  oneReplyLongAnswerBroken,
  speedMix,
  warmUpLines,
  warmUpTurns,
  windowClosedAt,
} from "../speed-stages.ts";

const at = 1_763_500_000_000;

/** A plain chat turn with every mark, its first bubble `total` after the webhook. */
function plainStages(total: number, model = 1470) {
  return {
    webhook: at,
    triage_started: at + 9,
    triage_done: at + 340,
    burst_started: at + 2,
    burst_closed: at + 343,
    dispatched: at + 400,
    accepted: at + 430,
    eve_turn_started: at + 450,
    eve_model_started: at + 485,
    model_request: at + 500,
    model_first_text: at + 485 + model - 400,
    model_finished: at + 485 + model - 5,
    eve_first_text: at + 485 + model,
    first_delivered: at + total,
  };
}

describe("a span between two marks", () => {
  it("is not measured where either mark is missing, never zero", () => {
    expect(
      spanOf({ webhook: at }, "webhook", "first_delivered")
    ).toBeUndefined();
    expect(
      spanOf({ first_delivered: at }, "webhook", "first_delivered")
    ).toBeUndefined();
    expect(
      spanOf({ webhook: at, first_delivered: at }, "webhook", "first_delivered")
    ).toBe(0);
  });

  it("names the spans the founders' reading names, in the order a turn passes them", () => {
    expect(plainSpans.map((span) => span.name)).toEqual([
      "door",
      "triage",
      "to_window",
      "pre_model_code",
      "lookup",
      "send_args",
      "queue",
      "turn_start",
      "request_build",
      "first_token",
      "generation",
      "release",
      "send",
      "send_checks",
      "send_out",
      "first_bubble",
      "first_call_start",
      "first_call_request_build",
      "first_call_first_token",
      "first_call_generation",
      "send_wait",
      "send_channel",
    ]);
  });

  it("reads the first call's marks and the send's start as spans of their own (gate stage, BOG2)", () => {
    // A two-call turn: the last call's marks put the first call inside turn_start (BOA1); the
    // first-write marks (BOB5) and send_started (BOB7) give the first call and the send apart.
    const stages = {
      ...plainStages(4000),
      first_eve_model_started: at + 470,
      first_model_request: at + 480,
      first_model_first_text: at + 1100,
      first_model_finished: at + 1400,
      reply_completed: at + 3700,
      send_started: at + 3710,
    };
    const spans = plainTurnRecord({
      arm: "founders",
      person: 1,
      index: 1,
      stages,
      tags: { route: "chat" },
    })?.spans;
    expect(spans?.first_call_start).toBe(20);
    expect(spans?.first_call_request_build).toBe(10);
    expect(spans?.first_call_first_token).toBe(620);
    expect(spans?.first_call_generation).toBe(300);
    expect(spans?.send_wait).toBe(10);
    expect(spans?.send_channel).toBe(290);
    // A turn open across the deploy: its first write landed after the last (a later part's send
    // started after the first bubble). A span read backwards is not measured, never negative.
    const open = plainTurnRecord({
      arm: "founders",
      person: 1,
      index: 1,
      stages: {
        ...stages,
        send_started: at + 4100,
        first_model_finished: at + 900,
      },
      tags: { route: "chat" },
    })?.spans;
    expect(open?.send_channel).toBeUndefined();
    expect(open?.send_wait).toBeUndefined();
    expect(open?.first_call_generation).toBeUndefined();
  });

  it("splits the send at reply_completed, after the typed checks and before the reads (BOA10)", () => {
    const stages = {
      webhook: at,
      eve_first_text: at + 2000,
      reply_completed: at + 2150,
      first_delivered: at + 2600,
    };
    const spans = plainTurnRecord({
      arm: "founders",
      person: 1,
      index: 1,
      stages,
      tags: { route: "chat" },
    })?.spans;
    expect(spans?.send).toBe(600);
    expect(spans?.send_checks).toBe(150);
    expect(spans?.send_out).toBe(450);
    // A later part's completion overwrote the mark: not this send's, so not measured.
    const late = plainTurnRecord({
      arm: "founders",
      person: 1,
      index: 1,
      stages: { ...stages, reply_completed: at + 4000 },
      tags: { route: "chat" },
    })?.spans;
    expect(late?.send).toBe(600);
    expect(late?.send_checks).toBeUndefined();
    expect(late?.send_out).toBeUndefined();
  });
});

describe("a turn's path (decision BOA1: the marks keep the last call's times)", () => {
  it("reads a one-call chat turn as plain", () => {
    expect(
      turnPathOf({
        stages: plainStages(2000),
        tags: { route: "chat" },
        modelCalls: 1,
      }).path
    ).toBe("plain");
  });

  it("reads a re-run with tools, a hedge copy or a second call as several calls", () => {
    const several: readonly Omit<Parameters<typeof turnPathOf>[0], "stages">[] =
      [
        { tags: { route: "chat", rerun_with_tools: "model-x" } },
        { tags: { route: "chat", hedge: "model-x" } },
        { tags: { route: "chat" }, modelCalls: 2 },
        {
          tags: { route: "chat" },
          calls: [
            {
              route: "reply",
              attempt: "first",
              inputTokens: 1,
              cachedTokens: 0,
              outputTokens: 1,
            },
            {
              route: "reply",
              attempt: "hedge",
              inputTokens: 1,
              cachedTokens: 0,
              outputTokens: 1,
            },
          ],
        },
      ];
    for (const input of several) {
      expect(turnPathOf({ stages: plainStages(2000), ...input }).path).toBe(
        "several_calls"
      );
    }
  });

  it("is not moved by a triage or judge retry on the same trace", () => {
    expect(
      turnPathOf({
        stages: plainStages(2000),
        tags: { route: "chat" },
        calls: [
          {
            route: "triage",
            attempt: "retry",
            inputTokens: 1,
            cachedTokens: 0,
            outputTokens: 1,
          },
          {
            route: "judge",
            attempt: "first",
            inputTokens: 1,
            cachedTokens: 0,
            outputTokens: 1,
          },
          {
            route: "reply",
            attempt: "first",
            inputTokens: 1,
            cachedTokens: 0,
            outputTokens: 1,
          },
        ],
      }).path
    ).toBe("plain");
  });

  it("keeps a lookup, a turn off chat and a turn with no model apart", () => {
    expect(
      turnPathOf({
        stages: { ...plainStages(2000), lookup_started: at + 350 },
        tags: { route: "chat" },
      }).path
    ).toBe("lookup");
    expect(
      turnPathOf({ stages: plainStages(2000), tags: { route: "tools" } }).path
    ).toBe("off_chat");
    expect(
      turnPathOf({
        stages: { webhook: at, first_delivered: at + 400 },
        tags: {},
      }).path
    ).toBe("no_model");
  });
});

describe("a plain turn's record", () => {
  it("holds marks after the webhook, closed tags and counts, and no word", () => {
    const record = plainTurnRecord({
      arm: "founders",
      person: 1,
      index: 3,
      stages: plainStages(1900),
      tags: {
        route: "chat",
        triage: "answered",
        // An open value is kept as present only.
        memory_high: "41",
        rerun_with_tools: "a-model-name",
        // Not a closed tag at all: never kept.
        said: "why is the sky blue",
      },
      bubbles: [42, 17],
    });
    expect(record?.marks.webhook).toBe(0);
    expect(record?.marks.first_delivered).toBe(1900);
    expect(record?.spans.first_bubble).toBe(1900);
    expect(record?.tags).toEqual({
      route: "chat",
      triage: "answered",
      memory_high: "1",
      rerun_with_tools: "1",
    });
    expect(JSON.stringify(record)).not.toContain("sky");
    expect(record?.path).toBe("several_calls");
  });

  it("has nothing to say about a turn with no webhook", () => {
    expect(
      plainTurnRecord({ arm: "a", person: 1, index: 1, stages: {}, tags: {} })
    ).toBeUndefined();
  });
});

describe("the stage table", () => {
  it("reproduces the path of CSP5's printed spans from rows", () => {
    const rows = Array.from({ length: 27 }, (_, index) =>
      plainTurnRecord({
        arm: "on",
        person: 1,
        index,
        stages: plainStages(1800 + index * 25),
        tags: { route: "chat" },
      })
    ).filter((row) => row !== undefined);
    const table = stageTable(rows);
    expect(table.first_bubble?.n).toBe(27);
    expect(table.first_bubble?.spread).toBe(
      shownSpread(rows.map((row) => row.spans.first_bubble ?? Number.NaN))
    );
    expect(table.to_window?.spread).toBe("343 [343-343] n=27");
    expect(table.first_bubble?.p50).toMatch(/^2125 \[/u);
    // No turn looked anything up: not measured, not zero.
    expect(table.lookup?.n).toBe(0);
    expect(table.lookup?.p50).toBe("-");
  });

  it("puts the spans of slow turns beside those of fast ones", () => {
    const fast = plainTurnRecord({
      arm: "a",
      person: 1,
      index: 1,
      stages: plainStages(1900),
      tags: { route: "chat" },
    });
    const slow = plainTurnRecord({
      arm: "a",
      person: 1,
      index: 2,
      stages: { ...plainStages(4000), eve_first_text: at + 3300 },
      tags: { route: "chat" },
    });
    const read = slowAgainstFast(
      [fast, slow].filter((row) => row !== undefined)
    );
    expect(read.over).toBe(1);
    expect(read.atOrUnder).toBe(1);
    expect(read.means.send?.slow).toBe(700);
    expect(read.means.send?.fast).toBe(1900 - 1955);
  });
});

describe("the counterfactual first bubble (C1 step 1)", () => {
  it("is never later than the one measured, and unmeasured without its mark", () => {
    const stages = plainStages(2400);
    expect(counterfactualFirstBubble(stages)).toBeUndefined();
    const settled = {
      ...stages,
      first_bubble_settled: stages.model_finished - 600,
    };
    expect(counterfactualFirstBubble(settled)).toBe(1800);
    // A settle mark after the model finished saves nothing.
    expect(
      counterfactualFirstBubble({
        ...stages,
        first_bubble_settled: stages.model_finished + 50,
      })
    ).toBe(2400);
  });
});

describe("the certificates", () => {
  it("reads one sitting as one block", () => {
    const reading = firstBubbleCertificate(
      Array.from({ length: 27 }, (_, i) => (i < 13 ? 1900 : 2300))
    );
    expect(reading.good).toBe(13);
    expect(reading.total).toBe(27);
    expect(reading.blocks).toBe(1);
  });

  it("combines three sittings in three hours as three blocks", () => {
    const sitting = (hour: number, good: number, total: number) =>
      Array.from({ length: total }, (_, index) => ({
        webhookAt: at + hour * 3_600_000 + index * 1000,
        spans: { first_bubble: index < good ? 1500 : 2500 },
      }));
    const combined = combinedCertificate([
      sitting(0, 60, 60),
      sitting(1, 59, 60),
      // A turn with no first bubble is not counted.
      [...sitting(2, 58, 58), { webhookAt: at + 2 * 3_600_000, spans: {} }],
    ]);
    expect(combined.blocks).toBe(3);
    expect(combined.total).toBe(178);
    expect(combined.good).toBe(177);
    expect(combined.hours).toHaveLength(3);
    expect(combined.verdict).toBe("certified");
  });

  it("puts how many tapbacks landed of how many were sent beside their certificate", () => {
    const reading = tapbackReading([371, 380, undefined, 420, Number.NaN]);
    expect(reading.reacted).toBe(3);
    expect(reading.of).toBe(5);
    expect(reading.certificate.total).toBe(3);
    expect(reading.certificate.good).toBe(3);
  });
});

describe("the lane's people (--people)", () => {
  it("refuses a plan that puts a person past 19 turns, counting every kind", () => {
    expect(turnsPerPersonCap).toBe(19);
    // The plan's certifying sitting as written: 66 plain and 20 tapbacks over 4 people is 22 each.
    expect(() => peoplePlan({ people: 4, plain: 66, reactions: 20 })).toThrow(
      /--people 5 or more/u
    );
    const five = peoplePlan({ people: 5, plain: 66, reactions: 20 });
    expect(five.map((person) => person.plain + person.reactions)).toEqual([
      18, 17, 17, 17, 17,
    ]);
    expect(five.reduce((sum, person) => sum + person.plain, 0)).toBe(66);
    expect(five.reduce((sum, person) => sum + person.reactions, 0)).toBe(20);
  });

  it("starts each person at their own place in the mix", () => {
    const plan = peoplePlan({ people: 2, plain: 38 });
    expect(plan.map((person) => person.plain)).toEqual([19, 19]);
    expect(plan.map((person) => person.mixOffset)).toEqual([0, 19]);
    expect(() => peoplePlan({ people: 0, plain: 1 })).toThrow(RangeError);
  });

  it("counts a person's unmeasured warm-up turns against the cap (BOA11)", () => {
    // 60 over 4 is 15 each; with 3 warm-ups, 18, under 19.
    const plan = peoplePlan({ people: 4, plain: 60, warmUp: 3 });
    expect(plan.map((person) => person.warmUp)).toEqual([3, 3, 3, 3]);
    expect(plan.map((person) => person.plain)).toEqual([15, 15, 15, 15]);
    // The plan's baseline as written, 38 over 2, is 19 each and 22 with the warm-ups.
    expect(() => peoplePlan({ people: 2, plain: 38, warmUp: 3 })).toThrow(
      /--people 3 or more/u
    );
    expect(peoplePlan({ people: 2, plain: 38 })[0]?.warmUp).toBe(0);
  });
});

describe("the founders' arm's warm-up (BOA11)", () => {
  it("steps a new person past the welcome's open question, which the answer lift reads back over our last 4 messages", () => {
    // 1 unmeasured turn already, then 3 more: the look-back then holds none of the welcome's lines.
    expect(warmUpTurns(4)).toBe(3);
    expect(warmUpTurns(1)).toBe(0);
    expect(laneArm("founders", { market: "au" }).warmsUp).toBe(true);
    expect(laneArm("off", {}).warmsUp).toBe(false);
    expect(laneArm("on", {}).warmsUp).toBe(false);
    expect(warmUpLines).toHaveLength(3);
    for (const line of warmUpLines) {
      expect(speedMix).not.toContain(line);
      expect(line).not.toMatch(/\?|thank|\byes\b|\bok\b/iu);
    }
  });
});

describe("a seeded memory", () => {
  it("is a file memory document of that many made-up lines", () => {
    const document = madeUpMemory(40);
    const lines = document.trim().split("\n");
    expect(lines[0]).toBe("<!-- eve-memory-file-v1 lastAllocatedIndex=40 -->");
    expect(lines).toHaveLength(41);
    expect(lines[40]).toMatch(/^40: /u);
    expect(document).not.toMatch(/'/u);
  });
});

describe("the machine check (fixed before any run)", () => {
  it("is void with another builder's process or a load over half the cores", () => {
    const quiet = machineCheck({
      processes: ["zsh", "node scripts/e2e-speed.ts"].slice(0, 1),
      loadAtStart: 3,
      loadAtEnd: 4,
      cores: 10,
    });
    expect(quiet.void).toBe(false);
    expect(
      machineCheck({
        processes: ["node node_modules/.bin/vitest run x"],
        loadAtStart: 1,
        cores: 10,
      }).void
    ).toBe(true);
    expect(
      machineCheck({ processes: [], loadAtStart: 1, loadAtEnd: 6, cores: 10 })
        .void
    ).toBe(true);
  });

  it("names what voided it by kind only, never a command line (BOA8)", () => {
    const seen = machineCheck({
      processes: [
        "node node_modules/.bin/vitest run a.test.ts --secret-looking-arg",
        "node vitest.mjs run b.test.ts",
        "node tsx scripts/e2e-browser.ts --port-base 1",
        "node tsx scripts/guard-host.ts --port 62951",
        "zsh",
      ],
      loadAtStart: 1,
      cores: 10,
    });
    expect(seen.others).toBe(4);
    expect(seen.kinds).toEqual({
      vitest: 2,
      "e2e-browser": 1,
      "guard-host": 1,
    });
    expect(JSON.stringify(seen)).not.toMatch(/secret|test\.ts|port/u);
  });
});

describe("this run's own processes, left out of the machine check", () => {
  it("leaves out the run, what started it and what it started, and keeps the rest", () => {
    const listed = [
      "  1     0 /sbin/launchd",
      " 10     1 node scripts/gate-lock.ts lane -- tsx scripts/e2e-speed.ts",
      " 11    10 node tsx scripts/e2e-speed.ts",
      " 12    11 node .output/server/index.mjs",
      " 20     1 node node_modules/.bin/vitest run other.test.ts",
      " 21    10 node scripts/e2e-browser.ts",
    ];
    // 21 is a sibling the gate lock started, not this run's.
    expect(othersOf(listed, 11)).toEqual([
      "/sbin/launchd",
      "node node_modules/.bin/vitest run other.test.ts",
      "node scripts/e2e-browser.ts",
    ]);
  });

  it("leaves out a standing bot and guard, which always run, and counts them apart (BOA8)", () => {
    const phone = "/home/someone/standing-bot";
    const listed = [
      "  1     0 /sbin/launchd",
      ` 30     1 SCREEN -dmS guard /bin/zsh -c cd '${phone}' && exec pnpm -s exec tsx scripts/guard-host.ts --port 61401`,
      " 31    30 node tsx scripts/guard-host.ts --port 61401",
      ` 40     1 node --require ${phone}/node_modules/tsx/dist/preflight.cjs scripts/dev-telegram.ts`,
      " 41    40 node scripts/dev-telegram.ts --port 4310 --web",
      " 42    41 node .output/server/index.mjs",
      " 50     1 node tsx scripts/guard-host.ts --port 62951",
      " 11     1 node tsx scripts/e2e-speed.ts",
    ];
    expect(othersOf(listed, 11, phone)).toEqual([
      "/sbin/launchd",
      "node tsx scripts/guard-host.ts --port 62951",
    ]);
    expect(foundersStanding(listed, phone)).toBe(5);
    // With no standing tree named, nothing is taken for one.
    expect(foundersStanding(listed, undefined)).toBe(0);
    const seen = machineCheck({
      processes: othersOf(listed, 11, phone),
      loadAtStart: 2,
      loadAtEnd: 2,
      cores: 18,
    });
    // Another builder's guard still voids the sitting; the standing bot alone does not.
    expect(seen.void).toBe(true);
    expect(
      machineCheck({
        processes: othersOf(
          listed.slice(0, 6).concat(listed.slice(7)),
          11,
          phone
        ),
        loadAtStart: 2,
        cores: 18,
      }).void
    ).toBe(false);
  });
});

/** One of Jev's triage spans, as the lane reads it: times and a size only. */
function triageSpan(
  startedAt: number,
  durationMs: number,
  outputTokens: number
) {
  return {
    startedAt,
    durationMs,
    outputTokens,
    route: "triage",
    adapter: "typesafe",
  };
}

describe("Jev's parts of a turn's triage, and the hour (H-3)", () => {
  const night = Date.parse("2026-11-20T23:00:00Z"); // 04:30 IST
  const span = triageSpan;

  it("names today's two halves by size, and leaves a decision the turn asked later out", () => {
    const parts = triageParts(
      [
        span(night + 1, 340, 301),
        span(night + 2, 680, 662),
        // Recall's own rerank, a quick question asked well after triage.
        span(night + 900, 120, 30),
      ],
      { triage_started: night }
    );
    expect(parts).toEqual({ parts: 2, first: 340, later: 680 });
  });

  it("names the three parts, the EQ part by the turn's own triage_eq_done mark", () => {
    expect(
      triageParts(
        [
          span(night + 1, 330, 301),
          span(night + 8, 352, 330),
          span(night + 1, 520, 400),
        ],
        { triage_started: night, triage_eq_done: night + 361 }
      )
    ).toEqual({ parts: 3, first: 330, eq: 352, rest: 520, eqDone: 361 });
  });

  it("reads triage_eq_done as unknown where a release wrote none, never as zero", () => {
    const parts = triageParts(
      [span(night + 1, 330, 301), span(night + 2, 520, 662)],
      {
        triage_started: night,
      }
    );
    expect(parts.eqDone).toBeUndefined();
    expect(triagePartsTable([{ startedAt: night, ...parts }]).eqDone).toBe(
      "unknown"
    );
  });

  it("puts each part's p50 [p10-p90] in the table, and by the IST hour the turn started in", () => {
    const table = triagePartsTable([
      { startedAt: night, parts: 2, first: 340, later: 680 },
      { startedAt: night + 60_000, parts: 2, first: 350, later: 670 },
      { startedAt: night + 2 * 3_600_000, parts: 2, first: 330, later: 340 },
    ]);
    expect(table.first).toMatch(/n=3$/u);
    expect(table.eq).toBe("-");
    expect(Object.keys(table.byIstHour)).toEqual(["04", "06"]);
    expect(table.byIstHour["04"]?.later).toMatch(/n=2$/u);
    expect(istHour(night)).toBe("04");
  });
});

describe("the sentinel mode (H-3)", () => {
  it("pins only candidates that drew the sentinel on half or more of their runs, unless triage read another route", () => {
    expect(
      pinnedByDraw([
        { message: "a", route: "chat", drew: [true, true] },
        { message: "b", route: "chat", drew: [true, false] },
        { message: "c", route: "chat", drew: [false, false] },
        { message: "d", route: "tools", drew: [true, true] },
        { message: "e", route: undefined, drew: [true, true] },
        { message: "f", route: "chat", drew: [] },
        { message: "g", route: "work", drew: [true] },
      ])
    ).toEqual(["a", "b", "e"]);
  });

  it("sends only pinned messages, made up, none of them in the speed mix", () => {
    expect(sentinelMix.length).toBeGreaterThan(0);
    for (const message of sentinelMix) {
      expect(sentinelCandidates).toContain(message);
      expect(speedMix).not.toContain(message);
    }
    expect(sentinelCandidates).toHaveLength(20);
  });
});

describe("a memory host of the lane's own", () => {
  it("is on this machine and never one of a standing bot's model hosts", () => {
    expect(ownMemoryHost("http://127.0.0.1:47701/")).toBe(
      "http://127.0.0.1:47701"
    );
    for (const port of ["61501", "61502", "61503", "61504"]) {
      expect(() => ownMemoryHost(`http://127.0.0.1:${port}`)).toThrow(
        /a standing bot's model hosts/u
      );
    }
    expect(() => ownMemoryHost("http://10.0.0.5:47701")).toThrow(
      /this machine/u
    );
  });
});

describe("the founders' switches as the session read them", () => {
  it("takes only the switches the arm knows, as true or false", () => {
    expect(foundersSwitchesFrom(undefined)).toEqual({});
    expect(
      foundersSwitchesFrom("replyAtTriage=true,firstBubbleEarly=false")
    ).toEqual({
      replyAtTriage: true,
      firstBubbleEarly: false,
    });
    expect(() => foundersSwitchesFrom("judgeChatReplies=true")).toThrow(
      /knows no switch/u
    );
    expect(() => foundersSwitchesFrom("replyAtTriage=on")).toThrow(
      /true or false/u
    );
  });

  it("knows the earlier hand-over at the sentinel, and sets it on the founders' arm only where given (BOB10)", () => {
    const switches = foundersSwitchesFrom("chatSentinelHandOver=true");
    expect(switches).toEqual({ chatSentinelHandOver: true });
    expect(
      laneArm("founders", { market: "au", switches }).overrides[
        "markets.au.features.chatSentinelHandOver"
      ]
    ).toBe(true);
    // Not given, the arm leaves it as the founders' plane has it: on at `internal` since EON1.
    expect(
      Object.keys(laneArm("founders", { market: "au" }).overrides)
    ).not.toContain("markets.au.features.chatSentinelHandOver");
  });
});

describe("a time inside a turn", () => {
  it("runs from the webhook to the first bubble, or to its settling", () => {
    expect(inTurn(at + 5, { webhook: at, first_delivered: at + 10 })).toBe(
      true
    );
    expect(inTurn(at + 11, { webhook: at, first_delivered: at + 10 })).toBe(
      false
    );
    expect(inTurn(at + 11, { webhook: at, settled: at + 20 })).toBe(true);
    expect(inTurn(at, {})).toBe(false);
  });
});

describe("the founders' Bot API round trip on the fake Telegram (BOA7)", () => {
  it("waits half the trip before the fake sees the call and half after it answers", async () => {
    const started = Date.now();
    let seenAfter = -1;
    const answer = await throughChannelTrip(200, () => {
      seenAfter = Date.now() - started;
      return Promise.resolve("sent");
    });
    const took = Date.now() - started;
    expect(answer).toBe("sent");
    expect(seenAfter).toBeGreaterThanOrEqual(95);
    expect(seenAfter).toBeLessThan(190);
    expect(took).toBeGreaterThanOrEqual(195);
  });

  it("adds nothing when no trip is given, and takes only a whole number of milliseconds up to 5 s", async () => {
    const started = Date.now();
    await throughChannelTrip(0, () => Promise.resolve(1));
    expect(Date.now() - started).toBeLessThan(20);
    expect(channelTripFrom(undefined)).toBe(0);
    expect(channelTripFrom("540")).toBe(540);
    expect(() => channelTripFrom("-1")).toThrow(/telegram-ms/u);
    expect(() => channelTripFrom("1.5")).toThrow(/telegram-ms/u);
    expect(() => channelTripFrom("9000")).toThrow(/telegram-ms/u);
    expect(() => channelTripFrom("fast")).toThrow(/telegram-ms/u);
  });
});

describe("the size of what a turn sends the model (BOA9)", () => {
  it("keeps each reply request's bytes on the turn, and none when not measured", () => {
    const record = plainTurnRecord({
      arm: "founders",
      person: 1,
      index: 2,
      stages: plainStages(1800),
      tags: { route: "chat", compact_soon: "1" },
      requestBytes: [61_234],
    });
    expect(record?.requestBytes).toEqual([61_234]);
    expect(record?.tags.compact_soon).toBe("1");
    const bare = plainTurnRecord({
      arm: "founders",
      person: 1,
      index: 1,
      stages: plainStages(1800),
      tags: { route: "chat" },
    });
    expect(bare?.requestBytes).toEqual([]);
  });
});

describe("when a turn's window closed, in each arm (SP1, SXR3I-60)", () => {
  // turn-19 of v0.33.20's gate 2, read from the speed lane's own Postgres (its window's start worked
  // back from window_end, 350 ms): it started at triage, so its claim came with triage's answer and
  // its window ran on to window_end. The second is made up, a turn that waited the window out.
  const startedAtTriage = {
    burst_started: 1_795_832_639_757,
    burst_closed: 1_795_832_639_828,
    speculation_started: 1_795_832_639_829,
    window_end: 1_795_832_640_107,
  };
  const waitedItOut = {
    burst_started: 1_795_832_700_000,
    burst_closed: 1_795_832_700_351,
    speculation_started: 1_795_832_700_062,
  };

  it("is the window's own end where the reply started at triage, and the claim where it waited", () => {
    expect(windowClosedAt(startedAtTriage)).toBe(1_795_832_640_107);
    expect(windowClosedAt(waitedItOut)).toBe(1_795_832_700_351);
    expect(windowClosedAt({ burst_started: at })).toBeUndefined();
  });

  it("puts a read that began inside the window before its close, which the claim at triage did not", () => {
    // The read first starts only once triage's danger part is in, so a millisecond after the claim.
    expect(
      startedAtTriage.speculation_started < startedAtTriage.burst_closed
    ).toBe(false);
    expect(
      startedAtTriage.speculation_started <
        (windowClosedAt(startedAtTriage) ?? 0)
    ).toBe(true);
    expect(
      waitedItOut.speculation_started < (windowClosedAt(waitedItOut) ?? 0)
    ).toBe(true);
  });
});

describe("a long answer under one reply (ONR4, SXR3I-61)", () => {
  const sentences = [
    "Kestrels hover by facing into the wind and beating their wings fast enough to hold still.",
    "Their eyes pick up ultraviolet light, so the trails small animals leave stand out to them.",
    "When a kestrel sees something worth catching it drops in stages, pausing before the dive.",
    "Most of what they catch is voles and beetles.",
  ];
  const answer = sentences.join(" ");
  const finished = 1_795_832_704_494;
  const oneMessage = {
    said: [answer],
    firstBubble: undefined,
    lastWriteAt: finished,
    firstTextAt: finished + 208,
    firstSentAt: finished + 230,
    answer,
  };

  it("keeps the shape: one message for their one message, once the model finished, each word once", () => {
    expect(oneReplyLongAnswerBroken(oneMessage)).toBeUndefined();
  });

  it("refuses the early first bubble one reply took away, as the lane last expected it", () => {
    // Before v0.31.0: the first bubble went early, tagged, and the rest followed as a second message.
    expect(
      oneReplyLongAnswerBroken({
        ...oneMessage,
        said: [sentences[0] ?? "", sentences.slice(1).join(" ")],
        firstBubble: "early",
      })
    ).toMatch(/2 messages for their one message/u);
    expect(
      oneReplyLongAnswerBroken({ ...oneMessage, firstBubble: "early" })
    ).toMatch(/early first bubble/u);
  });

  it("refuses words before the model finished, a sentence said twice, and an answer that never finished", () => {
    expect(
      oneReplyLongAnswerBroken({ ...oneMessage, firstTextAt: finished - 1 })
    ).toMatch(/before the model finished/u);
    expect(
      oneReplyLongAnswerBroken({ ...oneMessage, firstSentAt: finished - 1 })
    ).toMatch(/before the model finished/u);
    expect(
      oneReplyLongAnswerBroken({
        ...oneMessage,
        said: [`${answer} ${sentences[1] ?? ""}`],
      })
    ).toMatch(/was said 2 times/u);
    expect(
      oneReplyLongAnswerBroken({ ...oneMessage, lastWriteAt: undefined })
    ).toMatch(/never finished/u);
    expect(oneReplyLongAnswerBroken({ ...oneMessage, said: [] })).toMatch(
      /0 messages for their one message/u
    );
  });
});
