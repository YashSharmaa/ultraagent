/**
 * Which two reminders are one (W17, KX17, KG8). A restatement of the same reminder is one; a second
 * nudge asked for on purpose, or one that adds what the first left out, is another, whose words
 * the duplicate check must never throw away. Pure; made-up reminders.
 */
import { describe, expect, it } from "vitest";
import { sameReminder } from "@agent/lib/schedules/tools";

const said = (say: string) => ({ say, prompt: `Remind them: ${say}` });

describe("one reminder, said twice (W17)", () => {
  it.each([
    [
      "Review the Northwind invoice before paying.",
      "Review the new Northwind invoice before paying.",
    ],
    ["Take your meds", "Take your meds."],
    ["दवाई लेना", "दवाई लेना"],
  ])("%s and %s are one", (one, other) => {
    expect(sameReminder(said(one), said(other))).toBe(true);
  });
});

// Until KG8 each of these was refused as a duplicate, and the model told to set nothing.
describe("two reminders that share words (KG8)", () => {
  it.each([
    ["Take your meds", "Take your meds (second nudge)"],
    ["Call mom", "Call mom about the flight tickets"],
    ["Leave for the airport", "Leave for the airport: flight AI 302 at 18:40"],
    ["Send the Northwind invoice to Meera.", "Review the Northwind invoice."],
    ["दवाई लेना", "दवाई लेना, दोबारा"],
    ["Renew", "Renew the passport"],
  ])("%s and %s are two", (one, other) => {
    expect(sameReminder(said(one), said(other))).toBe(false);
  });
});
