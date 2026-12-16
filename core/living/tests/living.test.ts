import { describe, expect, it } from "vitest";
import { buttonIsValid, buttonLimits } from "../../ports/channel";
import { testPlane } from "@tests/helpers/control-plane";
import {
  elapsedClock,
  foundSoFarLine,
  jobCard,
  jobLeftLine,
  pricesSoFarLine,
  siteOfAddress,
} from "../job";
import type { JobView } from "../job";
import { silenceLine } from "../../orchestration/words";
import {
  answerKey,
  askTag,
  leftKey,
  offerKey,
  offerPickButtons,
  readOfferKey,
  readWorkKey,
  stopKey,
} from "../keys";

const taskId = "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab";

function valid(kind: "url" | "app" | "copy", value: string) {
  return buttonIsValid({ kind, label: "Open", value });
}

function callback(value: string) {
  return buttonIsValid({ kind: "callback", label: "Go", value });
}

function kept(offers: readonly object[]) {
  return JSON.stringify({ heading: "Fares", vertical: "flight", offers });
}

describe("callback keys (LM9)", () => {
  it("names a job's question and its option within Telegram's 64 bytes, with our two-byte mark", () => {
    const key = answerKey(taskId, "call_9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d", 3);
    expect(key).toMatch(/^t:3f2a9c1e:[0-9a-z]{1,8}:3$/u);
    expect(new TextEncoder().encode(`c:${key}`).byteLength).toBeLessThanOrEqual(
      64
    );
    expect(readWorkKey(key)).toEqual({
      kind: "answer",
      task: "3f2a9c1e",
      ask: askTag("call_9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d"),
      option: 3,
    });
    expect(readWorkKey(answerKey(taskId, "i-1", "y"))).toMatchObject({
      option: "y",
    });
  });

  it("tells two questions of one job apart, so a tap on the old one answers nothing new", () => {
    expect(askTag("interaction-a")).not.toBe(askTag("interaction-b"));
    expect(askTag("interaction-a")).toBe(askTag("interaction-a"));
  });

  it("reads stop and what's left, and nothing that is not ours", () => {
    expect(readWorkKey(stopKey(taskId))).toEqual({
      kind: "stop",
      task: "3f2a9c1e",
    });
    expect(readWorkKey(leftKey(taskId))).toEqual({
      kind: "left",
      task: "3f2a9c1e",
    });
    for (const other of [
      "consent",
      "t:3f2a9c1e",
      "t:3f2a9c1e:go",
      "t:3f2a9c1e:abc:maybe",
      "t:3f2a9c1e:abc:100",
      "t:not-hex!:stop",
      "o:2",
    ]) {
      expect(readWorkKey(other)).toBeUndefined();
    }
  });

  it("takes a pick from an offer by its number on the card", () => {
    expect(readOfferKey(offerKey(2))).toBe(2);
    expect(readOfferKey("o:0")).toBeUndefined();
    expect(readOfferKey("o:7")).toBeUndefined();
  });

  it("puts the pick a yes takes first under an offer, then each other pick by its number (LM10)", () => {
    expect(
      offerPickButtons({ picks: [1, 2, 3], pick: 2, label: "Take #{{number}}" })
    ).toEqual([
      [{ kind: "callback", label: "Take #2", value: "o:2" }],
      [
        { kind: "callback", label: "#1", value: "o:1" },
        { kind: "callback", label: "#3", value: "o:3" },
      ],
    ]);
    expect(
      offerPickButtons({ picks: [1], pick: 1, label: "Take #{{number}}" })
    ).toEqual([[{ kind: "callback", label: "Take #1", value: "o:1" }]]);
  });

  it("is a button every channel could carry", () => {
    for (const value of [stopKey(taskId), leftKey(taskId), offerKey(6)]) {
      expect(buttonIsValid({ kind: "callback", label: "Go", value })).toBe(
        true
      );
    }
  });
});

describe("one general button (LM1)", () => {
  it("takes only https or tg:// for a link, https for an app, and 1 to 256 characters to copy", () => {
    expect(valid("url", "https://example.com/p")).toBe(true);
    expect(valid("url", "tg://resolve?domain=bot")).toBe(true);
    expect(valid("url", "http://example.com/p")).toBe(false);
    expect(valid("url", "upi://pay?pa=a@b")).toBe(false);
    expect(valid("app", "tg://resolve?domain=bot")).toBe(false);
    expect(valid("copy", "")).toBe(false);
    expect(valid("copy", "x".repeat(buttonLimits.copyChars))).toBe(true);
    expect(valid("copy", "x".repeat(buttonLimits.copyChars + 1))).toBe(false);
  });

  it("holds a callback to 62 bytes of printable ASCII after a one-letter family", () => {
    expect(callback(`t:${"a".repeat(60)}`)).toBe(true);
    expect(callback(`t:${"a".repeat(61)}`)).toBe(false);
    expect(callback("t:with space")).toBe(false);
    expect(callback("stop")).toBe(false);
    expect(buttonIsValid({ kind: "callback", label: " ", value: "t:x" })).toBe(
      false
    );
  });
});

const words = testPlane().copy.tasks;

function view(overrides: Partial<JobView> = {}): JobView {
  return {
    label: "Delhi to Sydney flights",
    kind: "flight",
    status: "running",
    createdAt: 0,
    pagesRead: 0,
    ...overrides,
  };
}

describe("a job's card (LM5, LM6)", () => {
  it("shows the stage, the time so far, what was read and found, and the next step", () => {
    const card = jobCard(
      view({
        stage: "Looking on google.com",
        pagesRead: 4,
        found: "5 options, from ₹39,404",
      }),
      82_000,
      words,
      { buttons: true }
    );
    expect(card.text).toBe(
      [
        "Delhi to Sydney flights · 1:22",
        "Looking on google.com.",
        "4 pages read",
        "Found so far: 5 options, from ₹39,404",
        "Next: a card of fares.",
      ].join("\n")
    );
    expect(card.controls).toBe(true);
    expect(card.settled).toBe(false);
  });

  it("counts only news as a change: the clock alone is not one (C-10)", () => {
    const at = (now: number, extra: Partial<JobView> = {}) =>
      jobCard(view(extra), now, words, { buttons: true });
    expect(at(20_000).content).toBe(at(80_000).content);
    expect(at(20_000).text).not.toBe(at(80_000).text);
    expect(at(80_000, { pagesRead: 1 }).content).not.toBe(at(80_000).content);
    expect(at(80_000, { stage: "Filling in the form." }).content).not.toBe(
      at(80_000).content
    );
  });

  it("says what it waits on, and how to stop it where there are no buttons", () => {
    const card = jobCard(
      view({
        status: "waiting_approval",
        question: 'Okay to press "Add to cart"?',
      }),
      95_000,
      words,
      { buttons: false }
    );
    expect(card.text).toBe(
      [
        "Delhi to Sydney flights · 1:35 · waiting on you",
        'Waiting on you: Okay to press "Add to cart"?',
        'Say "cancel that" to stop it.',
      ].join("\n")
    );
  });

  it("settles on how it ended, promising nothing about what follows", () => {
    const ended = (status: JobView["status"], stopReason?: string) =>
      jobCard(
        view({ status, stopReason, finishedAt: 130_000, pagesRead: 7 }),
        999_000,
        words,
        { buttons: true }
      );
    expect(ended("done").text).toBe(
      "Delhi to Sydney flights · done in 2:10.\n7 pages read."
    );
    expect(ended("done").controls).toBe(false);
    expect(ended("done").settled).toBe(true);
    expect(ended("cancelled", "asked").text).toMatch(/· stopped\./u);
    expect(ended("cancelled", "no_answer").text).toMatch(
      /your question went unanswered/u
    );
    expect(ended("failed", "deadline").text).toMatch(
      /ran out of time after 2:10/u
    );
    expect(ended("failed", "budget").text).toMatch(/hit its limit after 2:10/u);
    expect(ended("failed", "worker_died").text).toMatch(/stopped after 2:10/u);
    // Its clock is fixed once it ends, so it is part of what it says.
    expect(ended("done").content).toBe(ended("done").text);
  });

  it("answers What's left? in one line", () => {
    expect(
      jobLeftLine(
        view({ stage: "Looking on google.com.", pagesRead: 3 }),
        125_000,
        words
      )
    ).toBe(
      "Delhi to Sydney flights: Looking on google.com, 3 pages read, 2:05 in. Next: a card of fares."
    );
    expect(
      jobLeftLine(
        view({ status: "waiting_approval", question: "Okay to book?" }),
        5000,
        words
      )
    ).toBe("Delhi to Sydney flights is waiting on your answer: Okay to book?");
  });

  it("shows parts done for a job run side by side, and its queue", () => {
    const research = (done: number) =>
      jobCard(
        view({ kind: "research", parts: { done, total: 3 }, pagesRead: 2 }),
        30_000,
        words,
        { buttons: true }
      ).text;
    expect(research(1)).toContain("Searching and reading.");
    expect(research(1)).toContain("2 pages read · 1 of 3 parts done");
    // Every part back: what they found is being checked, and the answer is next.
    expect(research(3)).toContain("Checking what it found.");
    expect(research(3)).toContain("Next: the answer.");
    expect(
      jobCard(view({ status: "queued" }), 1000, words, { buttons: true }).text
    ).toContain("Waiting its turn.");
  });

  it("keeps its clock as a clock", () => {
    expect(elapsedClock(0)).toBe("0:00");
    expect(elapsedClock(42_400)).toBe("0:42");
    expect(elapsedClock(725_000)).toBe("12:05");
    expect(elapsedClock(3_730_000)).toBe("1:02:10");
  });
});

describe("found so far, from what code kept", () => {
  it("counts the options and names the lowest price in one currency", () => {
    expect(
      foundSoFarLine(
        kept([
          {
            id: "1",
            title: "IndiGo",
            supplier: "IndiGo",
            price: { amountMinor: 4_545_200, currency: "INR" },
          },
          {
            id: "2",
            title: "Qantas",
            supplier: "Qantas",
            price: { amountMinor: 3_940_400, currency: "INR" },
          },
        ]),
        words
      )
    ).toBe("2 options, from ₹39,404");
  });

  it("says nothing it cannot read", () => {
    expect(foundSoFarLine(undefined, words)).toBeUndefined();
    expect(foundSoFarLine("not json", words)).toBeUndefined();
    expect(foundSoFarLine(kept([]), words)).toBeUndefined();
    expect(
      foundSoFarLine(kept([{ id: "1", title: "A", supplier: "B" }]), words)
    ).toBe("1 options");
  });

  it("names a site the way a person would", () => {
    expect(siteOfAddress("https://www.cradleworks.example/products/cot")).toBe(
      "cradleworks.example"
    );
    expect(siteOfAddress(undefined)).toBeUndefined();
  });
});

/** A price a store's page showed, as code keeps it for the job's progress (SXSY3-7). */
const seen = (url: string, amount: number, currency = "INR") => ({
  url,
  text: JSON.stringify({ amount, currency }),
});

describe("prices so far, before the card, from each store's own page (SXSY3-7)", () => {
  it("says each store's price once, newest first, in its progress note", () => {
    // Newest first, as the job's record reads them; Croma read twice keeps its newest.
    expect(
      pricesSoFarLine(
        [
          seen("https://www.croma.com/sony-wh-1000xm5/p/262565", 24_990),
          seen("https://www.flipkart.com/sony-wh-1000xm5/p/itm9", 24_989),
          seen("https://www.croma.com/sony-wh-1000xm5/p/262565", 26_990),
        ],
        words
      )
    ).toBe("₹24,990 at croma.com, ₹24,989 at flipkart.com");
    // And the line a silence says with it, where nothing else changes in place (SXSY3-7).
    expect(
      silenceLine(
        {
          id: "t",
          label: "Sony WH-1000XM5 prices",
          status: "running",
          createdAt: 0,
          sourcesRead: 3,
          found: "₹24,990 at croma.com, ₹24,989 at flipkart.com",
        },
        65_000,
        words
      )
    ).toBe(
      "Still on Sony WH-1000XM5 prices: 65s in. Found so far: ₹24,990 at croma.com, ₹24,989 at flipkart.com."
    );
  });

  it("says nothing it cannot read, and three stores at most", () => {
    expect(pricesSoFarLine([], words)).toBeUndefined();
    expect(
      pricesSoFarLine([{ url: "https://a.example/p", text: "{" }], words)
    ).toBeUndefined();
    expect(
      pricesSoFarLine([seen("https://a.example/p", 10, "rupees")], words)
    ).toBeUndefined();
    expect(
      pricesSoFarLine(
        ["a", "b", "c", "d"].map((store) =>
          seen(`https://${store}.example/p`, 100, "USD")
        ),
        words
      )
    ).toBe("$100 at a.example, $100 at b.example, $100 at c.example");
  });
});
