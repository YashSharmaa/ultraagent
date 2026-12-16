/**
 * The words the lanes' shared fakes tell a call off a turn's path by (`scripts/lib/off-turn.ts`)
 * are words the product still sends. SXS2-6 gave the occasion-noter new opening words, the fakes
 * kept the old ones, and on fakes no moment was ever kept: e2e-eq's moment points all timed out.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readMomentNotes } from "@core/memory/moments";
import { promptSeeds } from "@config/prompts/seeds";
import { seedPrompts } from "@tests/helpers/prompts";
import {
  backgroundMarkers,
  noteTakerMarker,
  scriptedNote,
} from "../../scripts/lib/off-turn";

/**
 * Where the product's own words for those calls live, besides the registry's seeds, which hold the
 * background worker's role text (`instruction/role.task-worker`) since the registry release.
 */
const productFiles = [
  // The call that writes a finished job's result, whose input alone holds `<findings>`.
  "core/orchestration/fan-in.ts",
  // The quick questions' cache keys, which a call carries as written.
  "core/turn/questions.ts",
  "core/memory/moments.ts",
  "agent/lib/memory/occasions.ts",
  "core/judge/questions.ts",
] as const;

const productTexts = [
  ...promptSeeds.map((seed) => seed.body),
  ...productFiles.map((file) =>
    readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")
  ),
];

describe("the fakes' markers", () => {
  it.each([...backgroundMarkers])(
    "%s is in the words the product sends",
    (marker) => {
      expect(productTexts.some((text) => text.includes(marker))).toBe(true);
    }
  );

  it("knows the note-taker by its registered opening words", () => {
    expect(
      seedPrompts.text("system/occasion-noter").text.startsWith(noteTakerMarker)
    ).toBe(true);
    expect(backgroundMarkers).toContain(noteTakerMarker);
  });

  it("writes a scripted moment the way the product's reader reads a note-taker's list", () => {
    expect(
      readMomentNotes(
        scriptedNote({
          note: { words: "job interview", day: "2026-11-29", time: "10:00" },
        })
      )
    ).toEqual([
      {
        words: "job interview",
        day: "2026-11-29",
        time: "10:00",
        checkIn: false,
      },
    ]);
  });
});
