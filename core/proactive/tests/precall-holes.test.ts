/**
 * A yes from Jev for a call is for the call as it read when asked. A call renamed since, such as
 * to "Therapy session", or with other people on it, is asked about again, so the old yes never
 * nudges a sensitive call (FDY6). Pure, made-up calls only.
 */
import { describe, expect, it } from "vitest";
import { helpCopySchema } from "../help";
import { PrecallPlan, precallText } from "../precall";
import type { PrecallPerson, PrecallRow } from "../precall";

const minute = 60_000;
const now = Date.parse("2026-11-16T04:30:00Z");
const timing = {
  leadMinutes: 10,
  earliestMinutes: 12,
  latestMinutes: 8,
  tickMinutes: 2,
  planAheadMinutes: 50,
};
const person: PrecallPerson = {
  userId: "made-up-user",
  market: "in",
  conversationId: "chat-made-up-user",
  zone: "Asia/Kolkata",
  subject: "made-up-subject",
};
const row = (title: string, others = ["neha@client.example"]): PrecallRow => ({
  key: "precall:made-up:1763268000000",
  prepKey: "prep:made-up:1763268000000",
  eventId: "made-up-event",
  start: now + 10 * minute,
  title,
  others,
  recurring: false,
});

describe("a verdict holds only for the call as it was asked about (FDY6)", () => {
  it("keeps the yes when the call reads the same", () => {
    const plan = new PrecallPlan();
    plan.plan(person, [row("Pricing follow-up")]);
    plan.settleVerdict(person.userId, row("x").key, "yes");
    plan.plan(person, [row("Pricing follow-up")]);
    expect(plan.unasked(person.userId)).toEqual([]);
    expect(plan.due(now, timing)).toHaveLength(1);
  });

  it("asks again when the call was renamed, and nudges nothing until then", () => {
    const plan = new PrecallPlan();
    plan.plan(person, [row("Pricing follow-up")]);
    plan.settleVerdict(person.userId, row("x").key, "yes");
    plan.plan(person, [row("Therapy session")]);
    expect(plan.unasked(person.userId).map((each) => each.title)).toEqual([
      "Therapy session",
    ]);
    expect(plan.due(now, timing)).toEqual([]);
  });

  it("asks again when other people were added", () => {
    const plan = new PrecallPlan();
    plan.plan(person, [row("Pricing follow-up")]);
    plan.settleVerdict(person.userId, row("x").key, "yes");
    plan.plan(person, [
      row("Pricing follow-up", ["neha@client.example", "lawyer@firm.example"]),
    ]);
    expect(plan.due(now, timing)).toEqual([]);
  });
});

describe("a nudge says the call's title once (FDY8)", () => {
  it("leads with the wish that names the call, and never repeats it", () => {
    // The schema's defaults, which the founders' set in config/copy.ts keeps for these keys.
    const copy = helpCopySchema.parse({});
    const said = Array.from({ length: 60 }, (_, at) =>
      precallText({
        row: { ...row("Board prep"), key: `precall:made-up-${String(at)}:1` },
        now,
        copy,
        briefWent: false,
        open: [],
      })
    );
    expect(said.map(({ text }) => text.split("Board prep").length - 1)).toEqual(
      said.map(() => 1)
    );
    const best = said.filter(({ warm }) => warm === "best");
    expect(best.length).toBeGreaterThan(0);
    expect(new Set(best.map(({ text }) => text))).toEqual(
      new Set(["All the best with Board prep in 10 minutes"])
    );
  });
});
