/**
 * "Is this the same matter?" without a model (ON-SAME-MATTER-A; the ontology review's I1-A): a
 * loose end ends with a job only when its words are all in the job's (step A, the job settle site),
 * a second start in one turn is the first one only when the two go the same way (the direction
 * rule), and a vowel sign stays inside its Hindi word. What it keeps apart that was one before is
 * listed here with its outcome, as the plan asks, and counted in production as turn tags.
 */
import { describe, expect, it } from "vitest";
import {
  directionsDiffer,
  labelWithin,
  labelsMatch,
  sharedLabelWords,
} from "../model";

/** XB5's live pairs: the job, then the loose end the reading kept beside it (decision XB5). */
const xb5 = [
  ["Delhi to Sydney Friday flight", "Delhi Sydney Friday flight"],
  ["Compare savings account rates", "Savings account rates"],
  [
    "Indian business accounts for US billing",
    "Business accounts for US billing",
  ],
  ["Tokyo trip in March", "March Tokyo trip"],
  ["Setting up a US LLC from India", "US LLC from India"],
  ["Compare SBI, HDFC and ICICI savings rates", "Savings rates"],
] as const;

/** The second start CH12's live run made in one turn: the same Tokyo trip, worded shorter. */
const ch12 = ["4-day Tokyo trip", "Tokyo trip"] as const;

/** Is a second start this turn the first ask, as `startTaskFromTurn` reads it now? */
const sameAsk = (wanted: string, started: string) =>
  labelsMatch(wanted, started) && !directionsDiffer(wanted, started);

/** Hindi kin words that differ only by a vowel sign or a few letters (the ontology review, A.7). */
const kin = [
  ["बेटा", "बेटी"],
  ["चाचा", "चाची"],
  ["मामा", "मामी"],
  ["नाना", "नानी"],
  ["दादा", "दादी"],
  ["मौसा", "मौसी"],
  ["फूफा", "फूफी"],
  ["भतीजा", "भतीजी"],
  ["भांजा", "भांजी"],
  ["पोता", "पोती"],
  ["साला", "साली"],
  ["लड़का", "लड़की"],
  ["बच्चा", "बच्ची"],
  ["जीजा", "जीजी"],
  ["ताऊ", "ताई"],
  ["भाई", "बहन"],
  ["पति", "पत्नी"],
  ["ससुर", "सास"],
  ["देवर", "देवरानी"],
  ["पापा", "मम्मी"],
] as const;

describe("a loose end ends with a job only when the job is all of it (step A)", () => {
  it.each(xb5)("still closes XB5's %j loose end %j", (job, loop) => {
    expect(labelWithin(loop, job)).toBe(true);
  });

  it("no longer closes their own promise when a narrower job ends", () => {
    // The worst case at the settle site: the job "Delhi flight" closed this promise as done.
    const loop = "Send Delhi flight receipts to accountant";
    expect(labelsMatch(loop, "Delhi flight")).toBe(true);
    expect(labelWithin(loop, "Delhi flight")).toBe(false);
  });

  it("is one-way, and one word is the same matter only as the whole of the other", () => {
    expect(labelWithin("Savings rates", "Compare savings account rates")).toBe(
      true
    );
    expect(labelWithin("Compare savings account rates", "Savings rates")).toBe(
      false
    );
    expect(labelWithin("Tokyo", "Tokyo")).toBe(true);
    expect(labelWithin("Tokyo", "Tokyo trip")).toBe(false);
    expect(labelWithin("", "Tokyo trip")).toBe(false);
  });
});

describe("a second start in one turn is the first one only when both go the same way", () => {
  it("keeps CH12's two starts as one errand", () => {
    expect(sameAsk(ch12[1], ch12[0])).toBe(true);
    expect(sameAsk(ch12[0], ch12[1])).toBe(true);
  });

  it.each([
    ["Flight to Mumbai", "Flight from Mumbai"],
    ["Delhi to Mumbai flights", "Mumbai to Delhi flights"],
    ["Hotel from Goa to Pune", "Hotel from Pune to Goa"],
    ["दिल्ली से मुंबई फ्लाइट", "मुंबई से दिल्ली फ्लाइट"],
    ["Delhi se Mumbai flight", "Mumbai se Delhi flight"],
  ])("starts both %j and %j, which the rule before made one", (one, other) => {
    expect(labelsMatch(one, other)).toBe(true);
    expect(directionsDiffer(one, other)).toBe(true);
    expect(sameAsk(one, other)).toBe(false);
  });

  it.each([
    // No direction word on one side says nothing either way.
    ["Delhi to Sydney Friday flight", "Delhi Sydney Friday flight"],
    // Word order alone is never read.
    ["Tokyo trip in March", "March Tokyo trip"],
    // The same ways, said in another order.
    ["Flights from Delhi to Mumbai", "Flights to Mumbai from Delhi"],
    ["Flight to Mumbai", "Mumbai flight"],
  ])("keeps %j and %j one ask", (one, other) => {
    expect(directionsDiffer(one, other)).toBe(false);
    expect(sameAsk(one, other)).toBe(true);
  });
});

describe("a vowel sign stays inside its Hindi word", () => {
  it("keeps one child's fee apart from the other's", () => {
    expect(labelsMatch("बेटी की फीस", "बेटा की फीस")).toBe(false);
    expect(labelWithin("बेटी की फीस", "बेटा की फीस भरनी है")).toBe(false);
  });

  it("keeps all 20 gendered and kin pairs apart in a label, where 16 were one matter", () => {
    const together = kin.filter(([one, other]) =>
      labelsMatch(`मेरे ${one} की फीस`, `मेरे ${other} की फीस`)
    );
    expect(together).toEqual([]);
    for (const [one, other] of kin) {
      expect(labelsMatch(one, other)).toBe(false);
    }
  });

  it("still finds the same Hindi matter, and a Hindi loose end within its job", () => {
    expect(labelsMatch("दिल्ली की फ्लाइट", "दिल्ली की फ्लाइट बुक करो")).toBe(true);
    expect(labelWithin("दिल्ली की फ्लाइट", "दिल्ली की फ्लाइट बुक करो")).toBe(true);
    expect(sharedLabelWords("बेटी की फीस", "बेटी की फीस भरनी है")).toBe(3);
  });

  it("reads a Latin accent as no letter, so an accented word is the plain one", () => {
    expect(labelsMatch("Résumé review", "Resume review")).toBe(true);
    expect(labelsMatch("Zoë birthday gift", "Zoe birthday gift")).toBe(true);
  });
});

describe("what it keeps apart that was one before, listed with its outcome", () => {
  it.each([
    // Two spellings of one Hindi word, which shared a key while every mark was a space.
    ["मां की दवाई", "माँ की दवाई"],
    ["सिया का जन्मदिन", "सीया का जन्मदिन"],
    ["फ्लाइट की टिकट", "फ़्लाइट की टिकट"],
    ["हिंदी की किताब", "हिन्दी की किताब"],
    ["ज़रूरी कागज़", "जरूरी कागज़"],
  ])("now keeps the spellings %j and %j apart", (one, other) => {
    expect(labelsMatch(one, other)).toBe(false);
  });

  it("leaves open a loose end that holds more than the job that ended", () => {
    // A visible false split, where the one before was a silent close: the next look back's
    // reader can still mark it done, and the job's turn carries `loop_kept_open`.
    const loop = "Tokyo trip in March for family";
    expect(labelsMatch(loop, "Tokyo trip in March")).toBe(true);
    expect(labelWithin(loop, "Tokyo trip in March")).toBe(false);
  });
});
