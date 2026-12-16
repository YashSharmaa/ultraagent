/**
 * The soak's world (decision LS11): the made-up asks steer the scripted model; a job reads the
 * made-up shop and finishes with a claim that cites what it read; the faults fall where the plan
 * puts them; and a page is real only inside an injected fault's window and for a rule that fault
 * should raise, so a page from a quiet stretch is false and pulls precision down.
 */
import { describe, expect, it } from "vitest";
import {
  askKindOf,
  evidenceIdsIn,
  faultAt,
  faultPlan,
  faultsCaught,
  metFault,
  pageVerdict,
  scriptedStep,
  soakAsk,
} from "../soak";

const minute = 60_000;

describe("the asks", () => {
  it("rotate chat, a job and a page, and say which they are", () => {
    const kinds = Array.from({ length: 6 }, (_, sent) => soakAsk(0, sent).kind);
    expect(kinds).toEqual(["chat", "chat", "job", "chat", "chat", "browser"]);
    for (let sent = 0; sent < 12; sent += 1) {
      const ask = soakAsk(3, sent);
      expect(askKindOf(ask.line)).toBe(ask.kind);
    }
  });
});

describe("people's places in the rotation", () => {
  it("differ, so at any step about a sixth of 20 people ask for a job", () => {
    for (let sent = 0; sent < 6; sent += 1) {
      const jobs = Array.from({ length: 20 }, (_, person) =>
        soakAsk(person, sent)
      ).filter(({ kind }) => kind === "job").length;
      expect([3, 4]).toContain(jobs);
    }
  });
});

describe("the scripted model", () => {
  const base = {
    afterToolResult: false,
    body: "",
    newJobId: () => "job-1",
  };

  it("starts a job once, then says it started", () => {
    const tools = ["start_task", "web_search"];
    const ask = soakAsk(0, 2).line;
    expect(scriptedStep({ ...base, tools, lastAsk: ask })).toMatchObject({
      call: "start_task",
      args: {
        assignment:
          "[job:job-1] look at made-up lamps on https://shop.example/list",
      },
    });
    expect(
      scriptedStep({ ...base, tools, lastAsk: ask, afterToolResult: true })
    ).toHaveProperty("say");
  });

  it("reads the made-up shop as a worker, then finishes citing what it read", () => {
    const tools = ["finish_task", "web_fetch"];
    expect(
      scriptedStep({ ...base, tools, lastAsk: "[job:job-1] look at" })
    ).toEqual({
      call: "web_fetch",
      args: { url: "https://shop.example/list" },
    });
    const read = '{"evidence_id":"e3f9"} and evidence_id: "e3f9"';
    expect(
      scriptedStep({
        ...base,
        tools,
        lastAsk: "[job:job-1] look at",
        afterToolResult: true,
        body: read,
      })
    ).toEqual({
      call: "finish_task",
      args: {
        claims: [
          {
            text: "The made-up shop lists 240 made-up lamps",
            evidence: ["e3f9"],
          },
        ],
      },
    });
    expect(evidenceIdsIn(read)).toEqual(["e3f9"]);
  });

  it("reads once: a read refused or empty is not tried again, and it finishes with what it has", () => {
    expect(
      scriptedStep({
        ...base,
        tools: ["finish_task", "web_fetch"],
        lastAsk: "[job:job-1] look at",
        afterToolResult: true,
        body: "that address is not one they gave",
      })
    ).toEqual({
      call: "finish_task",
      args: {
        claims: [
          { text: "The made-up shop lists 240 made-up lamps", evidence: [] },
        ],
      },
    });
  });

  it("asks for a job naming the made-up shop in full, so its worker may read it", () => {
    const ask = soakAsk(0, 2);
    expect(ask.kind).toBe("job");
    expect(ask.line).toContain("https://shop.example/list");
  });

  it("opens the made-up shop's page for a page ask, and talks otherwise", () => {
    expect(
      scriptedStep({
        ...base,
        tools: ["show_page"],
        lastAsk: soakAsk(0, 5).line,
      })
    ).toEqual({
      call: "show_page",
      args: { url: "https://shop.example/list" },
    });
    expect(
      scriptedStep({ ...base, tools: ["show_page"], lastAsk: "hey" })
    ).toHaveProperty("say");
  });
});

describe("faults and the verdict on a page", () => {
  const faults = faultPlan({
    since: 0,
    minutes: 30,
    kinds: ["vendor_outage", "account_refused"],
  });

  it("falls at a third and two thirds of the run", () => {
    expect(faults.map(({ kind, from, until }) => [kind, from, until])).toEqual([
      ["vendor_outage", 0.35 * 30 * minute, 0.35 * 30 * minute + 4 * minute],
      ["account_refused", 0.65 * 30 * minute, 0.65 * 30 * minute + 90_000],
    ]);
    expect(faultAt(faults, 12 * minute)?.kind).toBe("vendor_outage");
    expect(faultAt(faults, 5 * minute)).toBeUndefined();
  });

  it("calls a page real only for a rule its fault raises, inside the fault and its grace", () => {
    const outage = faults[0];
    if (!outage) throw new Error("no outage");
    expect(pageVerdict({ rule: "AL5", at: outage.from + minute }, faults)).toBe(
      "real"
    );
    // Each rule's grace is its own window: AL5 reads 10 minutes, AL4's second pair 30. Read on
    // the outage alone, since the refused account later in the run raises AL5 too.
    const alone = [outage];
    expect(
      pageVerdict({ rule: "AL5", at: outage.until + 9 * minute }, alone)
    ).toBe("real");
    expect(
      pageVerdict({ rule: "AL5", at: outage.until + 14 * minute }, alone)
    ).toBe("false");
    expect(
      pageVerdict({ rule: "AL4", at: outage.until + 25 * minute }, alone)
    ).toBe("real");
    // A rule no injected fault raises, or a page from a quiet stretch, is false.
    expect(pageVerdict({ rule: "AL9", at: outage.from + minute }, faults)).toBe(
      "false"
    );
    expect(pageVerdict({ rule: "AL5", at: 2 * minute }, faults)).toBe("false");
  });

  it("says whether a message met a fault, sent inside one or while one began", () => {
    const outage = faults[0];
    if (!outage) throw new Error("no outage");
    expect(metFault(faults, outage.from + minute, 0)).toBe(true);
    expect(metFault(faults, outage.from - 30_000, minute)).toBe(true);
    expect(metFault(faults, outage.from - 2 * minute, minute)).toBe(false);
    expect(metFault(faults, outage.until, minute)).toBe(false);
  });

  it("says which faults no page named", () => {
    const outage = faults[0];
    if (!outage) throw new Error("no outage");
    expect(
      faultsCaught(faults, [{ rule: "AL4", at: outage.from + 2 * minute }])
    ).toEqual([
      { kind: "vendor_outage", caught: true },
      { kind: "account_refused", caught: false },
    ]);
  });
});

describe("a page ask where the market's browser shows no page", () => {
  it("is answered in words, and the harness takes the look itself", () => {
    expect(
      scriptedStep({
        afterToolResult: false,
        body: "",
        newJobId: () => "job-1",
        tools: ["show_page"],
        lastAsk: soakAsk(0, 5).line,
        pages: false,
      })
    ).toHaveProperty("say");
  });
});
