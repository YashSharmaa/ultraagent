import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import {
  browserProgressOf,
  clockWords,
  creditedDeadline,
  heldEvidenceNote,
  mayResumeBrowser,
  offlineWords,
  outageAfterMs,
  outageOnBoot,
  pendingPressStage,
  resumeNote,
  worthSaying,
} from "../recovery";
import type { StageOutcome } from "../../browser/stage";
import { framedFromRecord } from "../../control-plane/registry/framed";
import type { EvidenceItem } from "../report";

const at = (iso: string) => Date.parse(iso);
const minute = 60_000;

describe("when coming back is the end of an outage (NL1)", () => {
  it("is one when the process started well after the last heartbeat", () => {
    expect(
      outageOnBoot({
        lastHeartbeatAt: at("2026-11-09T01:02:00+05:30"),
        bootAt: at("2026-11-09T08:40:00+05:30"),
      })
    ).toEqual({
      startedAt: at("2026-11-09T01:02:00+05:30"),
      endedAt: at("2026-11-09T08:40:00+05:30"),
    });
  });

  it("is none for a restart inside two missed beats", () => {
    const last = at("2026-11-09T01:02:00Z");
    expect(
      outageOnBoot({ lastHeartbeatAt: last, bootAt: last + outageAfterMs })
    ).toBeUndefined();
  });

  it("is none for a process that was up the whole gap and was only not swept", () => {
    // A harness, or a host with no schedule runner: the process started before the heartbeat.
    expect(
      outageOnBoot({
        lastHeartbeatAt: at("2026-11-09T05:00:00Z"),
        bootAt: at("2026-11-09T01:00:00Z"),
      })
    ).toBeUndefined();
  });

  it("is none on a fresh deployment with no heartbeat yet", () => {
    expect(
      outageOnBoot({ lastHeartbeatAt: undefined, bootAt: Date.now() })
    ).toBeUndefined();
  });

  it("tells a person only of one longer than a deploy", () => {
    expect(worthSaying({ startedAt: 0, endedAt: 20_000 })).toBe(false);
    expect(worthSaying({ startedAt: 0, endedAt: 7 * 60 * minute })).toBe(true);
  });
});

describe("a job gets back the time the outage took (NL1)", () => {
  const outage = {
    startedAt: at("2026-11-09T01:02:00Z"),
    endedAt: at("2026-11-09T08:40:00Z"),
  };
  const now = at("2026-11-09T08:41:00Z");

  it("keeps the time it had left when it went down, from now", () => {
    // A browser job due at 01:15 had 13 minutes left at 01:02, and gets them from 08:40.
    expect(
      creditedDeadline({
        deadlineAt: at("2026-11-09T01:15:00Z"),
        outage,
        now,
        kindDeadlineMs: 15 * minute,
      })
    ).toBe(at("2026-11-09T08:53:00Z"));
  });

  it("never gets more than twice its kind's deadline from now", () => {
    // A question left waiting 24 hours carries a deadline far ahead.
    expect(
      creditedDeadline({
        deadlineAt: at("2026-11-10T01:00:00Z"),
        outage,
        now,
        kindDeadlineMs: 5 * minute,
      })
    ).toBe(now + 10 * minute);
  });

  it("leaves a deadline that had passed before it went down", () => {
    expect(
      creditedDeadline({
        deadlineAt: at("2026-11-09T01:00:00Z"),
        outage,
        now,
        kindDeadlineMs: 5 * minute,
      })
    ).toBe(at("2026-11-09T01:00:00Z"));
  });
});

const stageItem = (stage: StageOutcome): EvidenceItem => ({
  id: "stage-1",
  kind: "stage",
  source: "browser_stage",
  text: JSON.stringify(stage),
});

describe("a browser job taken up again, never pressing twice (NL2)", () => {
  const options: EvidenceItem = {
    id: "options-1",
    kind: "options",
    source: "report_options",
    text: JSON.stringify({
      vertical: "flight",
      heading: "Delhi to Sydney",
      offers: [
        {
          id: "1",
          title: "IndiGo and Qantas",
          supplier: "google.com",
          price: { amountMinor: 3_940_400, currency: "INR" },
        },
        {
          id: "2",
          title: "Cathay",
          supplier: "google.com",
          price: { amountMinor: 4_768_900, currency: "INR" },
        },
      ],
    }),
  };
  const page: EvidenceItem = {
    id: "page-1",
    kind: "page",
    source: "browser_snapshot",
    url: "https://www.trip.com/flights/delhi-to-sydney",
    text: "Cheap flights Delhi to Sydney\nmore text",
  };

  it("reads how far it got from code's own record", () => {
    const progress = browserProgressOf([
      page,
      stageItem({
        stage: "search",
        merchant: "trip.com",
        total: null,
        currency: null,
        what_is_left: "Choose a fare.",
      }),
    ]);
    expect(progress.stage?.merchant).toBe("trip.com");
    expect(progress.stageEvidenceId).toBe("stage-1");
    // The page's words as its record holds them, framed as the record's (PRG243).
    expect(progress.lastPage?.title.kind).toBe("record");
    expect({
      title: progress.lastPage?.title.words,
      url: progress.lastPage?.url.words,
    }).toEqual({
      title: "Cheap flights Delhi to Sydney",
      url: "https://www.trip.com/flights/delhi-to-sydney",
    });
  });

  it("is taken up when nothing that commits was pressed, once", () => {
    const progress = browserProgressOf([page]);
    expect(
      mayResumeBrowser({ progress, attempts: 1, mostAttempts: 2 })
    ).toEqual({
      resume: true,
    });
    expect(
      mayResumeBrowser({ progress, attempts: 2, mostAttempts: 2 })
    ).toEqual({
      resume: false,
      why: "tried",
    });
  });

  it("is never taken up after a press that went through or might have", () => {
    for (const stage of ["confirmed", "unconfirmed"] as const) {
      const progress = browserProgressOf([
        stageItem({
          stage,
          merchant: "valisetta.example",
          total: "₹7,999",
          currency: "INR",
          what_is_left: "Nothing.",
          pressed: "Place order",
        }),
      ]);
      expect(
        mayResumeBrowser({ progress, attempts: 1, mostAttempts: 2 })
      ).toEqual({ resume: false, why: "pressed" });
    }
  });

  /** A bound press's record, as `notePress` writes it before the press. */
  const pressRecord: EvidenceItem = {
    id: "press-0123456789abcdef0123456789abcdef",
    kind: "tool_result",
    source: "browser_act",
    url: "https://book.example/review",
    text: 'Pressed "Confirm booking" on book.example once, after they said yes. The page showed a total of $84.00.',
  };
  const reviewStage = stageItem({
    stage: "review",
    merchant: "book.example",
    total: "$84.00",
    currency: "USD",
    what_is_left: "Only the final step.",
  });

  it("reads a press record after the last stage as pressed, and never resumes it (OR-RESUME-RECORDS)", () => {
    const progress = browserProgressOf([page, reviewStage, pressRecord]);
    // The press's words as its record holds them, framed as the record's (PRG243).
    const pressed = progress.pressed;
    expect({
      evidenceId: pressed?.evidenceId,
      button: pressed?.button.words,
      site: pressed?.site.words,
      total: pressed?.total?.words,
      url: pressed?.url,
    }).toEqual({
      evidenceId: pressRecord.id,
      button: "Confirm booking",
      site: "book.example",
      total: "$84.00",
      url: "https://book.example/review",
    });
    expect(pressed?.button.kind).toBe("record");
    // Main read only the stage, "review", and took the job up again.
    expect(
      mayResumeBrowser({ progress, attempts: 1, mostAttempts: 2 })
    ).toEqual({ resume: false, why: "pressed" });
  });

  it("reads a press that finished as settled: its page after it, or its stage", () => {
    const after: EvidenceItem = {
      id: "ev-after",
      kind: "page",
      source: "browser_act",
      url: "https://book.example/done",
      text: 'After pressing "Confirm booking": Booking confirmed.',
    };
    expect(
      browserProgressOf([page, pressRecord, after]).pressed
    ).toBeUndefined();
    expect(
      browserProgressOf([
        page,
        pressRecord,
        stageItem({
          stage: "unconfirmed",
          merchant: "book.example",
          total: "$84.00",
          currency: "USD",
          what_is_left: "Check.",
          pressed: "Confirm booking",
        }),
      ]).pressed
    ).toBeUndefined();
    // A run's second press whose stage the run had kept already: its page still settles it.
    expect(
      browserProgressOf([reviewStage, pressRecord, after, pressRecord]).pressed
        ?.evidenceId
    ).toBe(pressRecord.id);
  });

  it("names the press that may have landed to a try after a pause, and keeps it from pressing", () => {
    const note = resumeNote(
      seedPrompts,
      browserProgressOf([page, reviewStage, pressRecord])
    ).text;
    expect(note).toContain(
      'It may have pressed "Confirm booking" on book.example at $84.00'
    );
    expect(note).toMatch(
      /Nothing that commits them is pressed in this job again/u
    );
  });

  it("leaves a stage nothing confirmed for a press that may have landed, naming it", () => {
    const pressed = browserProgressOf([pressRecord]).pressed;
    expect(pressed).toBeDefined();
    if (!pressed) return;
    expect(pendingPressStage(pressed)).toMatchObject({
      stage: "unconfirmed",
      merchant: "book.example",
      total: "$84.00",
      pressed: "Confirm booking",
    });
  });

  it("tells the next try of any kind what it already holds, by id, title and host", () => {
    const search: EvidenceItem = {
      id: "search-1",
      kind: "search",
      source: "web_search",
      text: "Searched for: their own words\n1. a result",
    };
    const note = heldEvidenceNote(seedPrompts, [
      search,
      { ...page, id: "page-2", source: "web_fetch" },
      pressRecord,
    ])?.text;
    expect(note).toContain("- evidence_id search-1: a search's results");
    expect(note).toContain(
      '- evidence_id page-2: "Cheap flights Delhi to Sydney" (trip.com)'
    );
    // Code's records only: never the earlier try's words, its query or what it pressed.
    expect(note).not.toContain("their own words");
    expect(note).not.toContain("press-");
    expect(heldEvidenceNote(seedPrompts, [pressRecord])).toBeUndefined();
  });

  it("tells the next try where it got to, by ids it can cite", () => {
    const note = resumeNote(
      seedPrompts,
      browserProgressOf([page, options])
    ).text;
    expect(note).toContain("evidence_id options-1");
    expect(note).toContain("https://www.trip.com/flights/delhi-to-sydney");
    expect(note).toMatch(/never press anything that commits/iu);
  });

  it("sends it back to the product, not to a cart that went with the browser", () => {
    // The last page as its record holds it: the record's words (PRG243).
    const note = resumeNote(seedPrompts, {
      lastPage: {
        title: framedFromRecord("Your cart"),
        url: framedFromRecord("https://shop.example/cart"),
      },
    }).text;
    expect(note).toMatch(/cart or checkout that went with that browser/u);
    expect(note).not.toContain("https://shop.example/cart");
  });
});

describe("the one line a person hears (NL1)", () => {
  const copy = {
    offline: "I was offline from {{from}} to {{to}} (our side, not yours).",
    resuming: "Picking back up: {{labels}}.",
    missed: "Missed while I was down: {{items}}.",
    missedItem: '{{time}} "{{say}}"',
  };

  it("says when, what it picks back up and what came due, in one line", () => {
    expect(
      offlineWords(copy, {
        from: "1:02 am",
        to: "8:40 am",
        resuming: ["Delhi to Sydney flights", "bank comparison"],
        missed: [{ at: "7:00 am", say: "call the bank" }],
      })
    ).toBe(
      'I was offline from 1:02 am to 8:40 am (our side, not yours). Picking back up: Delhi to Sydney flights and bank comparison. Missed while I was down: 7:00 am "call the bank".'
    );
  });

  it("says only when, with nothing to pick up", () => {
    expect(
      offlineWords(copy, { from: "a", to: "b", resuming: [], missed: [] })
    ).toBe("I was offline from a to b (our side, not yours).");
  });

  it("counts the rest past five, and cuts a long label", () => {
    const words = offlineWords(copy, {
      from: "a",
      to: "b",
      resuming: ["one", "two", "three", "four", "five", "six", "x".repeat(200)],
      missed: [],
    });
    expect(words).toContain("and 2 more");
    expect(words.length).toBeLessThan(200);
  });

  it("reads times on their clock, with the day when it was not today", () => {
    const now = at("2026-11-09T03:10:00Z");
    expect(clockWords(at("2026-11-09T03:10:00Z"), "Asia/Kolkata", now)).toMatch(
      /^8:40\s?am$/u
    );
    expect(clockWords(at("2026-11-08T19:32:00Z"), "Asia/Kolkata", now)).toMatch(
      /^1:02\s?am$/u
    );
    expect(clockWords(at("2026-11-07T19:32:00Z"), "Asia/Kolkata", now)).toMatch(
      /^Sun 1:02\s?am$/u
    );
    expect(clockWords(at("2026-11-09T03:10:00Z"), undefined, now)).toMatch(
      /UTC$/u
    );
  });
});
