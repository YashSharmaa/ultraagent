import { describe, expect, it } from "vitest";
import {
  linkOfferLimits,
  personRefusal,
  replyRefusal,
  turnRefusal,
  withLineLast,
} from "../offer";
import type { LinkOfferTurn } from "../offer";

const light: LinkOfferTurn = {
  channel: "telegram",
  inGroup: false,
  incognito: false,
  crisis: false,
  dangerRead: true,
  personaOff: false,
  mayRide: true,
};

/**
 * Every fact the offer is given about a turn, held by the type check: a field added to it, the
 * reply's shape, a hold or a moment among them, does not compile here until it is named (SXR19).
 * Of the EQ read there is one, its one answer.
 */
const seen = {
  channel: true,
  inGroup: true,
  incognito: true,
  crisis: true,
  dangerRead: true,
  personaOff: true,
  mayRide: true,
  spoken: true,
} as const satisfies Record<keyof LinkOfferTurn, true>;

describe("the turn the iMessage offer may ride (IMO1, IMO3)", () => {
  it("is a light turn in their own Telegram chat, with no danger read", () => {
    expect(turnRefusal(light)).toBeUndefined();
  });

  it("is never a turn of a crisis, an unread danger, a serious moment, a group or incognito", () => {
    expect(
      [
        { ...light, channel: "imessage" },
        { ...light, inGroup: true },
        { ...light, incognito: true },
        { ...light, crisis: true },
        { ...light, dangerRead: undefined },
        { ...light, dangerRead: false },
        { ...light, mayRide: false },
        { ...light, personaOff: true },
      ].map(turnRefusal)
    ).toEqual([
      "not_telegram",
      "group",
      "incognito",
      "crisis",
      "danger_unread",
      "danger_unread",
      "not_light",
      "persona_off",
    ]);
  });

  it("reads of a turn only the facts it is given, of the EQ read its one answer (EQ18, SXR19)", () => {
    // Handed a turn that still carries the reply's shape, a hold, a health yes and the light read,
    // under the names they had here and have on the turn, it reads none of them, and none is among
    // the facts it is given (`seen`, which the type check holds to the offer's own). So a goodbye
    // there changes nothing while the answer is yes.
    const read: string[] = [];
    const carried = {
      ...light,
      get mode() {
        read.push("mode");
        return "farewell";
      },
      get eqMode() {
        read.push("eqMode");
        return "farewell";
      },
      get warmthHeld() {
        read.push("warmthHeld");
        return true;
      },
      get health() {
        read.push("health");
        return "yes";
      },
      get light() {
        read.push("light");
        return false;
      },
    };
    expect(turnRefusal(carried)).toBeUndefined();
    expect(read).toEqual([]);
    expect(
      ["mode", "eqMode", "warmthHeld", "health", "light"].filter((key) =>
        Object.hasOwn(seen, key)
      )
    ).toEqual([]);
    // Which hard moment it was, or that a goodbye, a repair or their own good news was theirs
    // (IMO3), stays with the answer (`agent/lib/eq/offers.ts`, tested on real SQL in
    // `tests/agent/messaging/imessage-offer.test.ts`): here a no is a no, by one code.
    expect(turnRefusal({ ...light, mayRide: false })).toBe("not_light");
  });

  it("is never a turn whose answer is spoken too, which would say the line again with no buttons", () => {
    expect(turnRefusal({ ...light, spoken: true })).toBe("spoken");
    expect(turnRefusal({ ...light, spoken: false })).toBeUndefined();
  });

  it("refuses a crisis before anything else it reads, and a group before the EQ read's answer", () => {
    expect(turnRefusal({ ...light, crisis: true, mayRide: false })).toBe(
      "crisis"
    );
    expect(turnRefusal({ ...light, inGroup: true, mayRide: false })).toBe(
      "group"
    );
    // An unread danger before it too, and the persona and a spoken answer after it.
    expect(turnRefusal({ ...light, dangerRead: false, mayRide: false })).toBe(
      "danger_unread"
    );
    expect(
      turnRefusal({ ...light, mayRide: false, personaOff: true, spoken: true })
    ).toBe("not_light");
  });
});

describe("the person it may be offered to (IMO2, IMO4)", () => {
  const asked = new Date("2026-11-20T09:00:00Z");
  const person = {
    ageStatus: "adult",
    ageAskedAt: asked,
    ageAskedAgainAt: null,
    offeredAt: null,
    device: "ios",
  } as const;

  it("is someone whose sign-up came from an iPhone or an iPad, never offered before", () => {
    expect(personRefusal(person)).toBeUndefined();
    // Asked their year and not answering it is a question had, not one still to come.
    expect(personRefusal({ ...person, ageStatus: "unknown" })).toBeUndefined();
    // Known an adult some other way, with nothing still to ask.
    expect(personRefusal({ ...person, ageAskedAt: null })).toBeUndefined();
  });

  it("is never a minor, someone told once already, or someone with no iPhone on record", () => {
    expect(
      [
        { ...person, ageStatus: "minor" },
        { ...person, offeredAt: new Date("2026-11-20T10:00:00Z") },
        { ...person, device: null },
        { ...person, device: "android" },
        { ...person, device: "mac" },
      ].map(personRefusal)
    ).toEqual(["minor", "told", "no_device", "no_device", "no_device"]);
  });

  it("waits while their age question is still to be asked, which comes first (XJ8)", () => {
    expect(
      [
        { ...person, ageStatus: "unknown", ageAskedAt: null },
        {
          ...person,
          ageAskedAt: null,
          ageAskedAgainAt: new Date("2026-11-21T09:00:00Z"),
        },
      ].map(personRefusal)
    ).toEqual(["age_first", "age_first"]);
  });
});

describe("the reply it rides (IMO6, IMO7)", () => {
  const line =
    "By the way, I'm on iMessage too. Want to link it? You'd send me a code from Messages, and both chats would share your memory and your list.";

  it("is one that asks them nothing, with room for the line in one message", () => {
    expect(
      replyRefusal({
        bubbles: ["Sunny all week in Sydney, 24 to 27."],
        line,
        room: 3800,
      })
    ).toBeUndefined();
  });

  it("is never one that asks them something already, so there is one question at a time", () => {
    for (const ending of [
      "Which day suits you?",
      "Let me know the time.",
      "Want me to set a reminder for it",
      "I can book it for Friday.",
    ]) {
      expect(
        replyRefusal({
          bubbles: ["Sunny all week in Sydney.", ending],
          line,
          room: 3800,
        })
      ).toBe("reply_asks");
    }
    expect(replyRefusal({ bubbles: ["", " "], line, room: 3800 })).toBe(
      "reply_asks"
    );
  });

  it("is never one the line would push past one message", () => {
    const reply = "Sunny all week in Sydney, 24 to 27.";
    expect(
      replyRefusal({
        bubbles: [reply],
        line,
        room: reply.length + 2 + line.length,
      })
    ).toBeUndefined();
    expect(
      replyRefusal({
        bubbles: [reply],
        line,
        room: reply.length + 1 + line.length,
      })
    ).toBe("too_long");
  });

  it("goes last, after a blank line, in the last bubble that says anything", () => {
    expect(withLineLast(["One.", "Two. ", ""], "Offer?")).toEqual([
      "One.",
      "Two.\n\nOffer?",
      "",
    ]);
    expect(withLineLast([], "Offer?")).toEqual(["Offer?"]);
  });

  it("stands for an hour, since it rides an answer", () => {
    expect(linkOfferLimits.standsMs).toBe(60 * 60_000);
  });
});
