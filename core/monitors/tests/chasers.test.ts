/**
 * Chasers on a fake clock (GAP-56, decisions WT5 and WT6; W-15 to W-17): a reply watch with a
 * deadline is silent when they reply, fires once at its time with the draft's message, and a time
 * in their night waits for 09:00. The week's sent mail is sorted in code into what to chase and
 * what to leave: a newsletter's address and an "FYI, no need to reply" are left out.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import {
  chaseAt,
  chaserMessages,
  cleanDraft,
  judgeChase,
  laterAt,
  localInstant,
  offNight,
  unansweredOf,
  wantsAnAnswer,
} from "../chase";
import type { MailSeen } from "../check";
import { monitorCopySchema, monitorTargetSchema } from "../model";
import { chaseText } from "../words";

const copy = monitorCopySchema.parse({});
const india = "Asia/Kolkata";
const hour = 60 * 60_000;
// Monday 9 November 2026, 11:00 in India.
const monday = Date.parse("2026-11-09T05:30:00Z");

const chaser = (at: number) => {
  const target = monitorTargetSchema.parse({
    kind: "reply",
    from: "Neha",
    threadId: "t-proposal",
    chase: {
      at,
      about: "the proposal",
      to: "neha@northwind.example",
      subject: "Proposal for Q1",
      sentAt: monday,
    },
  });
  if (target.kind !== "reply" || !target.chase) throw new Error("no chase");
  return { ...target, chase: target.chase };
};

/** One thread of theirs, sent at a moment, with its first words. */
function sentThread(
  id: string,
  to: string,
  subject: string,
  at: number,
  snippet = "Let me know what you think."
) {
  return {
    id,
    messages: [
      {
        from: "Yash <yash@founders.example>",
        to,
        date: new Date(at).toUTCString(),
        subject,
        snippet,
      },
    ],
  };
}

const mail = (id: string, from: string, at: number): MailSeen => ({
  id,
  threadId: "t-proposal",
  from,
  subject: "Re: Proposal for Q1",
  date: new Date(at).toUTCString(),
});

describe("when a chaser fires", () => {
  it("reads a wall-clock time where they are, and moves one in their night to 9am", () => {
    expect(
      new Date(localInstant("2026-11-12T17:00", india) ?? 0).toISOString()
    ).toBe("2026-11-12T11:30:00.000Z");
    // "in 3 days" from Monday 11:00 is Thursday 11:00, in their day.
    expect(chaseAt({ afterDays: 3, zone: india, now: monday })).toBe(
      monday + 72 * hour
    );
    // From Monday 23:30, three days lands at 23:30 Thursday: it waits for Friday 9:00.
    const late = Date.parse("2026-11-09T18:00:00Z");
    expect(
      new Date(
        chaseAt({ afterDays: 3, zone: india, now: late }) ?? 0
      ).toISOString()
    ).toBe("2026-11-13T03:30:00.000Z");
    // 06:00 waits for 09:00 the same morning.
    expect(
      new Date(
        offNight(Date.parse("2026-11-12T00:30:00Z"), india)
      ).toISOString()
    ).toBe("2026-11-12T03:30:00.000Z");
    // A time that has gone by is no chaser.
    expect(
      chaseAt({ by: "2026-11-01T10:00", zone: india, now: monday })
    ).toBeUndefined();
  });

  it("is silent while it waits, closes with no word when they reply, and fires once at its time", () => {
    const target = chaser(monday + 72 * hour);
    const state = { reply: { since: monday, seen: [] } };
    expect(
      judgeChase({ target, state, mail: [], now: monday + 24 * hour }).outcome
    ).toBe("quiet");
    // W-16: she replies on day 2, so nothing at 72 hours, and its record says why.
    const replied = judgeChase({
      target,
      state,
      mail: [
        mail("m1", '"Neha Rao" <neha@northwind.example>', monday + 30 * hour),
      ],
      now: monday + 30 * hour,
    });
    expect(replied.outcome).toBe("ended");
    expect(
      replied.outcome === "ended"
        ? replied.state?.reply?.chase?.closedBy
        : undefined
    ).toBe("replied");
    // W-15: no reply, and at 72 hours it fires.
    const fired = judgeChase({
      target,
      state,
      mail: [],
      now: monday + 72 * hour,
    });
    expect(fired.outcome).toBe("hit");
    // Once: after it fired, it is theirs to settle, and it says nothing more.
    const afterwards = judgeChase({
      target,
      state: {
        reply: {
          since: monday,
          seen: [],
          chase: { firedAt: monday + 72 * hour },
        },
      },
      mail: [],
      now: monday + 80 * hour,
    });
    expect(afterwards.outcome).toBe("quiet");
  });

  it("shows who it goes to and its exact words, so [Send] is a yes to just that", () => {
    const text = chaseText({
      hit: {
        kind: "chase",
        from: "Neha",
        about: "the proposal",
        to: "neha@northwind.example",
        sentAt: monday,
      },
      draft:
        "Hi Neha,\n\nJust checking you got the proposal I sent on Monday?\n\nCheers, Yash",
      copy,
      zone: india,
      now: monday + 72 * hour,
    });
    expect(text).toBe(
      "Neha hasn't replied about the proposal since you wrote on Mon, Nov 9.\nHere's a nudge, ready to go to neha@northwind.example:\n\nHi Neha,\n\nJust checking you got the proposal I sent on Monday?\n\nCheers, Yash"
    );
    // With no draft, it asks whether they want one.
    expect(
      chaseText({
        hit: { kind: "chase", from: "Neha" },
        draft: undefined,
        copy,
        zone: india,
        now: monday,
      })
    ).toContain("Want me to write Neha a nudge?");
  });

  it("[Later] means tomorrow at 9am or three days on, out of the night", () => {
    expect(
      new Date(
        laterAt({ choice: "tomorrow", zone: india, now: monday })
      ).toISOString()
    ).toBe("2026-11-10T03:30:00.000Z");
    expect(laterAt({ choice: "three_days", zone: india, now: monday })).toBe(
      monday + 72 * hour
    );
  });
});

describe("the draft", () => {
  it("is asked for from their own mail as data, with no one else's words in it", () => {
    const [system, user] = chaserMessages(seedPrompts, {
      toName: "Neha Rao",
      about: "the proposal",
      subject: "Proposal for Q1",
      theirLast: "Hi Neha,\nAttached is the proposal.\nCheers, Yash",
      sentDaysAgo: 3,
    });
    const said = JSON.stringify(user);
    expect(JSON.stringify(system)).toContain("copy the greeting, the sign-off");
    expect(said).toContain("Attached is the proposal");
    expect(said).toContain("3 days ago");
  });

  it("comes back as one body, with no subject line or placeholder, or not at all", () => {
    expect(
      cleanDraft("Subject: Following up\nHi Neha,\nAny thoughts?\nCheers")
    ).toBe("Hi Neha,\nAny thoughts?\nCheers");
    expect(cleanDraft("Hi [Name], any thoughts?")).toBeUndefined();
    expect(cleanDraft("ok")).toBeUndefined();
  });
});

describe("what they sent this week that got no reply (W-17)", () => {
  const now = Date.parse("2026-11-13T10:30:00Z");
  it("keeps the real ones, and counts the newsletter, the FYI and the answered", () => {
    const found = unansweredOf({
      threads: [
        sentThread(
          "a",
          "Neha Rao <neha@northwind.example>",
          "Proposal",
          monday
        ),
        sentThread("b", "Raj <raj@stripe.example>", "Intro", monday + 2 * hour),
        sentThread("c", "Ana <ana@acme.example>", "PO", monday + 4 * hour),
        sentThread("d", "newsletter@saas.example", "Unsubscribe me", monday),
        sentThread(
          "e",
          "Sam <sam@team.example>",
          "Notes",
          monday,
          "FYI, no need to reply."
        ),
        {
          id: "f",
          messages: [
            ...sentThread("f", "Vik <vik@ex.example>", "Deck", monday).messages,
            {
              from: "Vik <vik@ex.example>",
              to: "yash@founders.example",
              date: new Date(monday + 6 * hour).toUTCString(),
              subject: "Re: Deck",
              snippet: "Thanks!",
            },
          ],
        },
        // Sent yesterday: not three days yet.
        sentThread("g", "Lee <lee@ex.example>", "Hello", now - 24 * hour),
      ],
      mine: new Set(["yash@founders.example"]),
      since: monday - 12 * hour,
      quietMs: 3 * 24 * hour,
      now,
      most: 20,
    });
    expect(found.kept.map(({ to }) => to)).toEqual([
      "neha@northwind.example",
      "raj@stripe.example",
      "ana@acme.example",
    ]);
    expect(found.left).toEqual({ list: 1, fyi: 1, answered: 1 });
    expect(
      wantsAnAnswer({
        from: undefined,
        to: "noreply@x.example",
        date: undefined,
        subject: undefined,
        snippet: "",
      }).wants
    ).toBe(false);
  });
});
