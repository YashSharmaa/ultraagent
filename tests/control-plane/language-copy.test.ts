import { describe, expect, it } from "vitest";
import plane from "@config/control-plane";
import type { ErrandView } from "@core/errands/model";
import { errandStatusLines } from "@core/errands/words";
import { readTaskCommand } from "@core/orchestration/words";
import { languageKeyOf } from "@core/turn/language";

/** Every language the fixed lines can read has its line in the shipped copy (decision IC4). */
describe("the fixed lines ship in every language they can read", () => {
  const keys = [
    "hinglish",
    "Devanagari",
    "Tamil",
    "Telugu",
    "Bengali",
    "Gujarati",
    "Gurmukhi",
    "Kannada",
    "Malayalam",
    "Odia",
    "Urdu",
    "Arabic",
    "es",
    "fr",
    "pt",
    "de",
    "it",
  ];

  it.each(keys)("%s", (key) => {
    expect(plane.copy.stillWorkingIn[key]).toBeTruthy();
    // The "On it" line for long work, the one line one reply lets go before the answer (S2).
    expect(plane.copy.onItIn[key]).toBeTruthy();
    expect(plane.copy.readingFileIn[key]).toBeTruthy();
    // "Want the rest?" too, so a reply in their language never ends in English (BST4).
    expect(plane.copy.overflowHintIn[key]).toBeTruthy();
  });
});

/** "status" in Hindi gets its lines in Hindi, and its times said the Hindi way (CV-7, KB9). */
describe("the status lines in the language they asked in", () => {
  const now = Date.UTC(2026, 10, 9, 6, 0, 0);
  const zone = "Asia/Kolkata";
  const errands: readonly ErrandView[] = [
    {
      id: "errand-2",
      kind: "job",
      state: "running",
      handle: 2,
      label: "Goa fares",
      createdAt: now - 240_000,
      progress: { stage: "running", since: now - 240_000, sourcesRead: 4 },
      sourceId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab",
    },
    {
      id: "errand-3",
      kind: "reminder",
      state: "scheduled",
      handle: 3,
      label: "Call mum",
      createdAt: now - 60_000,
      // 9:00 am in Kolkata, the next day.
      nextAt: Date.UTC(2026, 10, 10, 3, 30, 0),
      sourceId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ac",
    },
  ];

  it("reads a Hindi status ask, and answers it in Hindi with a Hindi time", () => {
    const asked = "क्या चल रहा है?";
    expect(readTaskCommand(asked)).toEqual({ kind: "status" });
    const lines = errandStatusLines(
      errands,
      now,
      zone,
      plane.copy.errands,
      languageKeyOf(asked)
    );
    expect(lines).toEqual([
      "#2 Goa fares: 4 मिनट से चल रहा है, 4 स्रोत पढ़े",
      "#3 Call mum: कल सुबह 9:00 बजे",
    ]);
    expect(lines.join("\n")).not.toMatch(/\b(?:am|pm|min|in)\b/u);
  });

  it("answers Hinglish in Hinglish, and English as it always was", () => {
    expect(
      errandStatusLines(errands, now, zone, plane.copy.errands, "hinglish")
    ).toEqual([
      "#2 Goa fares: 4 minute se chal raha hai, 4 sources padhe",
      "#3 Call mum: kal subah 9:00 baje",
    ]);
    expect(
      errandStatusLines(errands, now, zone, plane.copy.errands, undefined)
    ).toEqual([
      "#2 Goa fares: 4 min in, 4 sources read",
      "#3 Call mum: tomorrow at 9:00 am",
    ]);
  });
});
