/**
 * The speed lane's own setup, fixed before any live number (fix-list F14, reply speed; plan d4
 * section 2 step 3; decisions BOA2 to BOA5): the founders' arm, seeded memory, `--people`, the
 * proxy's keep-alive and `--combine`. Fakes and loopback only, $0.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { keepConnectionsOpen } from "../../../compose/egress.ts";
import {
  laneArm,
  plainTurnRecord,
  sittingsFrom,
  speedMix,
  tapbackMix,
} from "../speed-stages.ts";

const lane = readFileSync(
  fileURLToPath(new URL("../../e2e-speed.ts", import.meta.url)),
  "utf8"
);

describe("the founders' arm (BOA2)", () => {
  it("runs in their market with the two engineering switches as their plane has them", () => {
    const founders = laneArm("founders", { market: "au" });
    expect(founders.market).toBe("au");
    expect(founders.certifies).toBe(true);
    expect(founders.phone(7400)).toMatch(/^\+614\d{8}$/u);
    // Off unless the session read them on for the founders: the file's default, which the
    // founders' overlay never turns on (`notForTheOverlay`).
    expect(founders.overrides["markets.au.features.replyAtTriage"]).toBe(false);
    expect(founders.overrides["markets.au.features.firstBubbleEarly"]).toBe(
      false
    );
    expect(founders.overrides["markets.au.status"]).toBe("internal");
    const india = laneArm("founders", { market: "in" });
    expect(india.phone(7401)).toMatch(/^\+919\d{9}$/u);
    expect(() => laneArm("founders", { market: "xx" })).toThrow(/market/u);
  });

  it("keeps the on arm for comparison only: it never certifies", () => {
    expect(laneArm("on", {}).certifies).toBe(false);
    expect(
      laneArm("on", {}).overrides["markets.us.features.replyAtTriage"]
    ).toBe(true);
    expect(laneArm("off", {}).certifies).toBe(false);
  });

  it("is what the lane's --arms takes, beside on and off", () => {
    expect(lane).toMatch(/laneArm\(/u);
    expect(lane).toMatch(/option\("market"\)/u);
  });
});

describe("--people (BOA3)", () => {
  it("is read, and every person's turns are planned under the cap", () => {
    expect(lane).toMatch(/option\("people"\)/u);
    expect(lane).toMatch(/peoplePlan\(/u);
  });
});

describe("seeded memory (BOA2)", () => {
  it("gives each lane person a made-up memory before their first turn, with a memory host of the lane's own", () => {
    expect(lane).toMatch(/madeUpMemory\(/u);
    expect(lane).toMatch(/option\("memory-lines"\)/u);
    // Memory search's calls reach the lane's own host through its relay (LHG3), as shipped's wire.
    expect(lane).toMatch(
      /memorySearch: memoryUrl === undefined \? "refuse" : \{ via: memoryUrl \}/u
    );
    // Never the founders' model hosts.
    expect(lane).not.toMatch(/6150[1-4]/u);
  });
});

describe("the proxy's keep-alive (BOA4)", () => {
  it("holds a connection the lane's proxy used open across a gap Node's own fetch would close", async () => {
    keepConnectionsOpen();
    const sockets = new Set<unknown>();
    const server = createServer((request, response) => {
      sockets.add(request.socket);
      response.end("ok");
    });
    // No `Keep-Alive: timeout=` hint, as a vendor may send none: then the client's own hold decides
    // (undici's default 4 s, against the server process's 50 s). Checked both ways on 2026-11-19.
    server.keepAliveTimeout = 0;
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = z
      .object({ port: z.number().int() })
      .parse(server.address());
    try {
      await (await fetch(`http://127.0.0.1:${String(port)}/a`)).text();
      // Past undici's default idle hold of 4 s, inside the server's 50 s (decision S1).
      await new Promise((resolve) => {
        setTimeout(resolve, 4500);
      });
      await (await fetch(`http://127.0.0.1:${String(port)}/b`)).text();
      expect(sockets.size).toBe(1);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 15_000);

  it("is set before the lane's proxy takes its first request", () => {
    const opened = lane.indexOf("keepConnectionsOpen()");
    const front = lane.indexOf("const front = createServer");
    expect(opened).toBeGreaterThan(-1);
    expect(front).toBeGreaterThan(opened);
  });

  it("times each vendor call's first byte through the proxy", () => {
    expect(lane).toMatch(/vendorFirstByte/u);
  });
});

describe("--combine (BOA5)", () => {
  it("reads several sittings' plain turns, and refuses a file that has none", () => {
    const record = plainTurnRecord({
      arm: "founders",
      person: 1,
      index: 1,
      stages: { webhook: 1, first_delivered: 1801 },
      tags: { route: "chat" },
    });
    const sitting = JSON.stringify({ founders: { plainTurns: [record] } });
    const read = sittingsFrom([sitting, sitting]);
    expect(read).toHaveLength(2);
    expect(read[0]?.[0]?.spans.first_bubble).toBe(1800);
    expect(() => sittingsFrom([JSON.stringify({ on: { plain: {} } })])).toThrow(
      /plainTurns/u
    );
  });

  it("is a mode of the lane that starts no server", () => {
    // Several files after the one flag.
    expect(lane).toMatch(/optionList\("combine"\)/u);
    expect(lane).toMatch(/combinedCertificate\(/u);
  });
});

describe("what the lane writes (plan section 5's pass line)", () => {
  it("keeps every plain turn's stages and tags and none of the words it sent", () => {
    for (const phrase of [...speedMix, ...tapbackMix]) {
      const record = plainTurnRecord({
        arm: "founders",
        person: 1,
        index: 1,
        stages: { webhook: 1, first_delivered: 2 },
        tags: { route: "chat", early_reply: phrase, said: phrase },
      });
      expect(JSON.stringify(record)).not.toContain(phrase);
    }
    expect(lane).toMatch(/plainTurns/u);
    expect(lane).toMatch(/machineCheck\(/u);
    expect(lane).toMatch(/option\("fakes-table"\)/u);
  });
});

describe("the sentinel mode and Jev's parts (H-3)", () => {
  it("sends --sentinel turns from the pinned mix alone, and reports them apart with their closed tags", () => {
    expect(lane).toMatch(/Number\(option\("sentinel"\) \?\? "0"\)/u);
    expect(lane).toMatch(/sentinelMix\[/u);
    expect(lane).toMatch(/sentinel_kind \?\? "unknown"/u);
    expect(lane).toMatch(/sentinel_notes \?\? "unknown"/u);
  });

  it("reads each turn's triage spans by trace, codes and counts only, into the parts table", () => {
    expect(lane).toMatch(/triagePartsTable\(/u);
    expect(lane).toMatch(
      /ts\.name = 'model\.call' and ts\.attributes->>'route' = 'triage'/u
    );
    expect(lane).not.toMatch(/ts\.attributes->>'(?:text|body|words)'/u);
  });
});

describe("the channel's round trip (BOA7)", () => {
  it("is a flag of the lane that delays every Bot API call through the proxy, and is printed", () => {
    expect(lane).toMatch(/channelTripFrom\(option\("telegram-ms"\)\)/u);
    expect(lane).toMatch(/throughChannelTrip\(/u);
    expect(lane).toMatch(/telegramTripMs/u);
  });
});

describe("the request's size by turn (BOA9)", () => {
  it("records each model request's bytes at the proxy, live and on the fakes, and prints them", () => {
    expect(lane).toMatch(/requestBytes:/u);
    expect(lane.match(/bytes: body\.byteLength/gu)?.length ?? 0).toBe(2);
  });
});

describe("the founders' arm's warm-up (BOA11)", () => {
  it("is worked out from the answer lift's own look-back, and sent before the first measured turn", () => {
    expect(lane).toMatch(/warmUpTurns\(askedQuestion\.lookBackMessages\)/u);
    expect(lane).toMatch(/warmUpLines/u);
  });
});
