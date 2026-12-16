import type { ChannelTransport } from "../../ports/channel";
import { transportAuthenticatesSender } from "../entry";
import { describe, expect, it } from "vitest";
import {
  decideReplyDelivery,
  decideTurnSettlement,
  onlyNotedSomething,
  finishedATask,
  withOverflowHint,
} from "../delivery";

const fresh = {
  newestInboundId: 5n,
  turnInboundId: 5n,
  narrationSent: false,
};

describe("reply delivery", () => {
  it("delivers a reply when nothing newer has arrived", () => {
    expect(
      decideReplyDelivery({ ...fresh, phase: "reply", text: "hey" })
    ).toEqual({ action: "deliver", bubbles: ["hey"] });
  });

  it("drops a stale reply when a newer message exists", () => {
    expect(
      decideReplyDelivery({
        ...fresh,
        newestInboundId: 6n,
        phase: "reply",
        text: "hey",
      })
    ).toEqual({ action: "drop", reason: "stale" });
  });

  it("compares ids as numbers, not text", () => {
    expect(
      decideReplyDelivery({
        ...fresh,
        newestInboundId: 10n,
        turnInboundId: 9n,
        phase: "reply",
        text: "hey",
      })
    ).toEqual({ action: "drop", reason: "stale" });
  });

  it('never makes a bubble of a line with nothing to read in it, a "…" before the answer (PW6)', () => {
    for (const [text, bubbles] of [
      [
        "…\n\nHere's a weekend in Goa: beaches Saturday, Old Goa Sunday.",
        ["Here's a weekend in Goa: beaches Saturday, Old Goa Sunday."],
      ],
      ["Planning it now…\n\n…", ["Planning it now…"]],
      [
        "·\n\nगोवा में एक वीकेंड: शनिवार को समुद्र तट।",
        ["गोवा में एक वीकेंड: शनिवार को समुद्र तट।"],
      ],
      ["...\n\n👍", ["👍"]],
    ] as const) {
      expect(decideReplyDelivery({ ...fresh, phase: "reply", text })).toEqual({
        action: "deliver",
        bubbles,
      });
    }
    // Nothing else to read is silence, as a bare "…" has been since BST3.
    expect(
      decideReplyDelivery({ ...fresh, phase: "reply", text: "…\n\n·" })
    ).toEqual({ action: "drop", reason: "empty" });
    expect(
      decideReplyDelivery({ ...fresh, phase: "narration", text: "…\nOn it." })
    ).toEqual({ action: "deliver", bubbles: ["On it."] });
  });

  it("treats an empty reply as chosen silence", () => {
    expect(
      decideReplyDelivery({ ...fresh, phase: "reply", text: " " })
    ).toEqual({ action: "drop", reason: "empty" });
  });

  it("sends one status line on the way to more work", () => {
    expect(
      decideReplyDelivery({
        ...fresh,
        phase: "narration",
        text: "checking\nhang on",
      })
    ).toEqual({ action: "deliver", bubbles: ["checking"] });
  });

  it("does not send a second status line", () => {
    expect(
      decideReplyDelivery({
        ...fresh,
        narrationSent: true,
        phase: "narration",
        text: "still checking",
      })
    ).toEqual({ action: "drop", reason: "narration_already_sent" });
  });

  it("still delivers the final reply after a status line", () => {
    expect(
      decideReplyDelivery({
        ...fresh,
        narrationSent: true,
        phase: "reply",
        text: "done",
      })
    ).toEqual({ action: "deliver", bubbles: ["done"] });
  });
});

describe("how much goes out", () => {
  const long = Array(20)
    .fill("one two three four five six seven eight nine ten.")
    .join(" ");

  it("holds a long reply to a page, and says what is left", () => {
    const decision = decideReplyDelivery({
      ...fresh,
      phase: "reply",
      text: long,
    });
    expect(decision).toMatchObject({ action: "deliver" });
    expect(decision).toHaveProperty("overflow");
  });

  it("gives more to someone who asked for it", () => {
    const decision = decideReplyDelivery({
      ...fresh,
      phase: "reply",
      text: long,
      depth: true,
    });
    expect(decision).not.toHaveProperty("overflow");
  });

  it("asks about what did not fit on the last bubble, in its own line", () => {
    expect(
      withOverflowHint(
        { bubbles: ["one", "two"], overflow: "three" },
        "want the rest?"
      )
    ).toEqual(["one", "two\nwant the rest?"]);
  });

  it("asks nothing when nothing was left", () => {
    expect(withOverflowHint({ bubbles: ["one"] }, "want the rest?")).toEqual([
      "one",
    ]);
  });
});

describe("turn settlement", () => {
  const settled = { delivered: true, droppedAsStale: false, workRan: false };

  it("says nothing after a normal turn", () => {
    expect(decideTurnSettlement({ ...settled, outcome: "completed" })).toEqual({
      action: "none",
    });
  });

  it("does not let a question be met with silence", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        outcome: "completed",
        neededWords: true,
      })
    ).toEqual({ action: "apologize", kind: "empty_after_work" });
  });

  it("lets a model say nothing to what wanted no answer", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        outcome: "completed",
        neededWords: false,
      })
    ).toEqual({ action: "none" });
  });

  it("has nothing to add once they have had an answer", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: true,
        outcome: "completed",
        neededWords: true,
      })
    ).toEqual({ action: "none" });
  });

  it("does not speak over a reply something newer replaced", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        droppedAsStale: true,
        outcome: "completed",
        neededWords: true,
      })
    ).toEqual({ action: "none" });
  });

  it("stays silent when the model chose no reply", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        outcome: "completed",
      })
    ).toEqual({ action: "none" });
  });

  it("apologizes when work ran and nothing came of it", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        workRan: true,
        outcome: "completed",
      })
    ).toEqual({ action: "apologize", kind: "empty_after_work" });
  });

  it("does not call a job's start by a reaction work that came to nothing (DZ1)", () => {
    const started = {
      ...settled,
      delivered: false,
      workRan: true,
      neededWords: true,
      startMarked: true,
    };
    expect(decideTurnSettlement({ ...started, outcome: "completed" })).toEqual({
      action: "none",
    });
    expect(decideTurnSettlement({ ...started, outcome: "failed" })).toEqual({
      action: "apologize",
      kind: "turn_failed",
    });
  });

  it("does not call writing something down work that came to nothing", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        workRan: true,
        onlyNoted: true,
        outcome: "completed",
      })
    ).toEqual({ action: "acknowledge" });
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: true,
        workRan: true,
        onlyNoted: true,
        outcome: "completed",
      })
    ).toEqual({ action: "none" });
  });

  it.each([
    // Steering work under way, alone or with a note, finishes nothing (XA4).
    [["adjust_task"], false],
    [["errand_control", "offer_next"], false],
    [["answer_task", "profile__save_memory"], false],
    [["profile__save_memory"], false],
    [[], false],
    // Starting a job, or a setting, finishes nothing either: its result comes later (XB4).
    [["start_task"], false],
    [["set_spend_limits"], false],
    [["start_task", "profile__save_memory"], false],
    [["google-connect"], false],
    // Something looked up, made or set for them does.
    [["adjust_task", "web_search"], true],
    [["web_search"], true],
    [["make_page"], true],
    [["schedules-create"], true],
    [["set_spend_limits", "buy"], true],
  ])(
    "reads %j as a turn that finished a task of theirs: %s (SU9, FI7, XB4)",
    (names, finished) => {
      expect(finishedATask(names)).toBe(finished);
    }
  );

  it.each([
    [["set_time_zone"], true],
    [["profile__save_memory"], true],
    [["profile__remove_memory", "set_time_zone"], true],
    [["personal_info__update"], true],
    [[], false],
    [["web_search"], false],
    [["profile__save_memory", "web_search"], false],
    [["time_at"], false],
  ])("reads %j as only noting something: %s", (names, noted) => {
    expect(onlyNotedSomething(names)).toBe(noted);
  });

  it("apologizes for a failed turn", () => {
    expect(
      decideTurnSettlement({ ...settled, delivered: false, outcome: "failed" })
    ).toEqual({ action: "apologize", kind: "turn_failed" });
  });

  it("names an unavailable route, which is not the person's fault to retry", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        errorCode: "chain.empty",
        outcome: "failed",
      })
    ).toEqual({ action: "apologize", kind: "route_unavailable" });
  });

  it("apologizes on a failure even after a status line went out", () => {
    expect(
      decideTurnSettlement({ ...settled, delivered: true, outcome: "failed" })
    ).toEqual({ action: "apologize", kind: "turn_failed" });
  });

  it("stays quiet when a newer message replaced this turn", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        outcome: "cancelled",
      })
    ).toEqual({ action: "none" });
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        droppedAsStale: true,
        workRan: true,
        outcome: "completed",
      })
    ).toEqual({ action: "none" });
  });

  it("does not treat an unknown outcome as success", () => {
    expect(
      decideTurnSettlement({
        ...settled,
        delivered: false,
        outcome: "exploded",
      })
    ).toEqual({ action: "apologize", kind: "turn_failed" });
  });
});

describe("sender proof", () => {
  it.each([
    "imessage",
    "amb",
    "telegram",
    "telegram_business",
    "whatsapp",
    "simulator",
  ] as const)("%s has been assessed", (transport) => {
    expect(transportAuthenticatesSender(transport)).toBe(true);
  });

  it.each(["sms", "rcs"] as const)("%s proves nothing", (transport) => {
    expect(transportAuthenticatesSender(transport)).toBe(false);
  });

  it("a transport nobody has heard of proves nothing either", () => {
    // SAFETY: a transport the type system never saw is the point of this test.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- See above.
    const unheard = "carrier-pigeon" as ChannelTransport;
    expect(transportAuthenticatesSender(unheard)).toBe(false);
  });
});
