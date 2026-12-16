import { describe, expect, it } from "vitest";
import { groupCopySchema } from "../copy";
import {
  pollResultLine,
  pollTally,
  splitCard,
  splitManageView,
} from "../cards";
import type { SplitCardState } from "../cards";
import {
  onlyTheOwnerTaps,
  pollKey,
  readGroupKey,
  roomKey,
  splitKey,
} from "../keys";
import { cleanPoll, countsFor, pollLimits, pollResult } from "../poll";

const copy = groupCopySchema.parse({});
const now = Date.UTC(2026, 10, 14, 6, 0);

describe("cleanPoll", () => {
  it("keeps a poll's words to what a native poll carries, and its close within bounds", () => {
    const poll = cleanPoll({
      question: "  Saturday   dinner? ",
      options: ["Tavo", " Mossbury", "", "Bob's Bar"],
      closesAt: now + 60_000,
      now,
    });
    expect(poll).toEqual({
      ok: true,
      question: "Saturday dinner?",
      options: ["Tavo", "Mossbury", "Bob's Bar"],
      closesAt: now + pollLimits.minOpenMs,
    });
    const far = cleanPoll({
      question: "q",
      options: ["a", "b"],
      closesAt: now * 2,
      now,
    });
    expect(far.ok && far.closesAt).toBe(now + pollLimits.maxOpenMs);
    const unset = cleanPoll({ question: "q", options: ["a", "b"], now });
    expect(unset.ok && unset.closesAt).toBe(now + pollLimits.defaultOpenMs);
  });

  it("refuses a poll with one answer, too many, or the same answer twice", () => {
    expect(cleanPoll({ question: "q", options: ["a"], now }).ok).toBe(false);
    expect(
      cleanPoll({
        question: "q",
        options: Array.from({ length: 11 }, (_, i) => String(i)),
        now,
      }).ok
    ).toBe(false);
    expect(
      cleanPoll({ question: "q", options: ["Tavo", "tavo"], now })
    ).toEqual({
      ok: false,
      reason: "repeats",
    });
  });
});

describe("pollResult", () => {
  it("reads a winner, a tie and nobody from counts alone", () => {
    expect(pollResult([4, 1, 1], 6)).toEqual({
      kind: "winner",
      option: 0,
      votes: 4,
      voters: 6,
    });
    expect(pollResult([2, 2, 0], 4)).toEqual({
      kind: "tie",
      options: [0, 1],
      votes: 2,
      voters: 4,
    });
    expect(pollResult([0, 0], 0)).toEqual({ kind: "none" });
    expect(countsFor(3, [5, -1])).toEqual([5, 0, 0]);
  });

  it("says the result in the room's words, and the tally in the owner's chat", () => {
    const poll = {
      question: "Saturday dinner?",
      options: ["Tavo", "Mossbury", "Bob's Bar"],
    };
    expect(pollResultLine(copy, poll, pollResult([4, 1, 1], 6))).toBe(
      "Saturday dinner?: Tavo won, 4 of 6 votes."
    );
    expect(pollResultLine(copy, poll, pollResult([2, 2, 0], 4))).toBe(
      "Saturday dinner?: a tie between Tavo and Mossbury, 2 votes each."
    );
    expect(pollTally(poll.options, [3, 2, 0])).toBe(
      "Tavo 3, Mossbury 2, Bob's Bar 0"
    );
  });
});

describe("group keys (GR7)", () => {
  const id = "0f3a9c1e-2b4d-4e6f-8a1b-9c2d3e4f5a6b";

  it("round-trips every tap, within a callback's bytes", () => {
    const keys = [
      splitKey({ kind: "claim", split: id, share: 2 }),
      splitKey({ kind: "manage", split: id }),
      splitKey({ kind: "confirm", split: id, share: 0 }),
      splitKey({ kind: "nudge", split: id, share: 7 }),
      splitKey({ kind: "cancel", split: id }),
      pollKey({ kind: "end", poll: id }),
      pollKey({ kind: "follow", poll: id }),
      pollKey({ kind: "skip", poll: id }),
      roomKey({ kind: "show", group: id }),
      roomKey({ kind: "drop", group: id }),
    ];
    for (const key of keys) {
      expect(new TextEncoder().encode(key).byteLength).toBeLessThanOrEqual(62);
      expect(readGroupKey(key)).toBeDefined();
    }
    expect(
      readGroupKey(splitKey({ kind: "claim", split: id, share: 2 }))
    ).toEqual({
      on: "split",
      kind: "claim",
      split: "0f3a9c1e",
      share: 2,
    });
  });

  it("lets the room only claim: every other tap is the owner's", () => {
    const claim = readGroupKey(
      splitKey({ kind: "claim", split: id, share: 1 })
    );
    const confirm = readGroupKey(
      splitKey({ kind: "confirm", split: id, share: 1 })
    );
    const end = readGroupKey(pollKey({ kind: "end", poll: id }));
    expect(claim && onlyTheOwnerTaps(claim)).toBe(false);
    expect(confirm && onlyTheOwnerTaps(confirm)).toBe(true);
    expect(end && onlyTheOwnerTaps(end)).toBe(true);
  });

  it("reads nothing that is not ours, or not well formed", () => {
    for (const value of [
      "g:s0f3a9c1e:p",
      "g:s0f3a9c1e:m:1",
      "g:x0f3a9c1e:p:1",
      "t:abc",
      "g:sZZZZZZZZ:x",
    ]) {
      expect(readGroupKey(value)).toBeUndefined();
    }
  });
});

describe("splitCard (GR11, GR14)", () => {
  const card: SplitCardState = {
    id: "0f3a9c1e-2b4d-4e6f-8a1b-9c2d3e4f5a6b",
    label: "Saturday dinner",
    currency: "INR",
    totalMinor: 485_000,
    payer: 0,
    shares: [
      { name: "Asha", amountMinor: 161_666 },
      { name: "Sam", amountMinor: 161_667, claimedBy: "Sam" },
      { name: "Riya", amountMinor: 161_667 },
    ],
    hadCharges: false,
    state: "open",
    owner: "Asha",
  };

  it("draws every share to the paisa, a pay button each through our page, and claims as claims", () => {
    const drawn = splitCard(copy, card, {
      kind: "upi",
      links: new Map([
        [1, "https://t.example/pay/one"],
        [2, "https://t.example/pay/two"],
      ]),
    });
    expect(drawn.text).toBe(
      [
        "Saturday dinner: ₹4,850, split 3 ways",
        "Asha paid, and their share is ₹1,616.66",
        "Sam owes Asha ₹1,616.67, marked paid by Sam",
        "Riya owes Asha ₹1,616.67",
        "Tap your button to pay Asha: it opens your UPI app with the amount filled in, and you approve it there.",
      ].join("\n")
    );
    expect(
      drawn.buttons.map((row) =>
        row.map(({ kind, label }) => `${kind}:${label}`)
      )
    ).toEqual([
      ["url:Sam: pay ₹1,616.67"],
      ["url:Riya: pay ₹1,616.67", "callback:Riya: I've paid"],
      ["callback:Who's paid?", "callback:Cancel split"],
    ]);
  });

  it("gives PayID and the amount as copy buttons in Australia", () => {
    const drawn = splitCard(
      copy,
      { ...card, currency: "AUD" },
      {
        kind: "payid",
        payId: "asha@example.com.au",
        reference: "Saturday dinner",
      }
    );
    const [first, sam] = drawn.buttons;
    expect(first?.map(({ kind, value }) => [kind, value])).toEqual([
      ["copy", "asha@example.com.au"],
      ["copy", "Saturday dinner"],
    ]);
    expect(sam?.[0]).toEqual({
      kind: "copy",
      label: "Sam: copy $1,616.67",
      value: "1616.67",
    });
  });

  it("takes the owner's details off while someone new is in the room, and says so", () => {
    const drawn = splitCard(copy, card, { kind: "held" });
    expect(drawn.text).toContain(
      "Asha's pay details are off for now, since someone new joined."
    );
    expect(
      drawn.buttons.flat().some(({ kind }) => kind === "url" || kind === "copy")
    ).toBe(false);
  });

  it("settles once everyone the payer is owed by is paid, with no buttons left", () => {
    const drawn = splitCard(
      copy,
      {
        ...card,
        shares: card.shares.map((share, index) =>
          index === 0 ? share : Object.assign({}, share, { confirmed: true })
        ),
      },
      { kind: "none" }
    );
    expect(drawn.text).toContain("All settled.");
    expect(drawn.buttons).toEqual([]);
  });

  it("shows the owner alone who has paid, with [<name> paid] and one reminder each", () => {
    const nudged = card.shares.map((share, index) =>
      index === 2 ? Object.assign({}, share, { nudged: true }) : share
    );
    const view = splitManageView(
      copy,
      { ...card, shares: nudged },
      { inChat: false, group: "Hike" }
    );
    expect(view.text).toBe(
      [
        "Only you see this. Saturday dinner:",
        "Sam ₹1,616.67: marked paid by Sam",
        "Riya ₹1,616.67: not marked yet",
      ].join("\n")
    );
    expect(view.buttons.map((row) => row.map(({ label }) => label))).toEqual([
      ["Sam paid", "Remind Sam"],
      ["Riya paid"],
    ]);
  });
});
