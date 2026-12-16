/**
 * The demo's golden test (acceptance round 2, step S2; decision SXS2-S2-12). Step S2 moved the
 * demo's words from code into the registry, which the registry release had moved too: since the two
 * merged (PRG297) they are `note/demo.head`, `note/demo.tail` and each step's own seed, with a place
 * or for none (`note/demo.<step>` and `-somewhere`). Its cold check found the move made with no
 * golden capture, and one word changed with no row: the place where none is known had gone from
 * "where they are" to "where they live". `golden/demo-note.before.json` was written from the code
 * before the move, `demoNote` in `core/turn/abilities.ts` at d49d30f7, for every mix of the four
 * abilities its steps read and four places (a city with a country, a country, a city, neither). It
 * is never regenerated from the new code.
 *
 * The plan is compared where our forecast source does not serve, which is the code-era's one way to
 * the weather (a web search). Where it serves, the weather step is new words of S2's (scenario 53,
 * `note/demo.forecast`), held by `core/turn/tests/abilities.test.ts`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  slotFromClock,
  slotFromControlPlane,
} from "@core/control-plane/registry/slot-text";
import { demoPlan, demoSteps } from "@core/turn/abilities";
import type { Abilities } from "@core/turn/abilities";
import { seedPrompts } from "@tests/helpers/prompts";

const before = z
  .strictObject({
    capturedAt: z.literal("d49d30f7"),
    cases: z.array(
      z.strictObject({
        abilities: z.strictObject({
          pictures: z.boolean(),
          makeFiles: z.boolean(),
          browser: z.boolean(),
          search: z.boolean(),
        }),
        place: z.strictObject({
          city: z.string().optional(),
          country: z.string().optional(),
        }),
        note: z.string().nullable(),
      })
    ),
  })
  .parse(
    JSON.parse(
      readFileSync("tests/registry/golden/demo-note.before.json", "utf8")
    )
  );

/** Every ability off: the code-era note read only the four the capture sets. */
const nothingOn: Abilities = {
  search: false,
  readLinks: false,
  browser: false,
  photos: false,
  voiceNotes: false,
  documents: false,
  makeFiles: false,
  pictures: false,
  photoEdits: false,
  memory: false,
  mail: false,
  calendar: false,
  contacts: false,
  teamChat: false,
  notes: false,
  crm: false,
  issues: false,
  codeHost: false,
  apps: false,
  meetingNotes: false,
  voiceReplies: false,
  reminders: false,
  payments: false,
  videoMoments: false,
  recordings: false,
  madeAudio: false,
  madeVideo: false,
  // Their own AI apps' errands (SXS2-C2-13), which no demo step reads.
  agentApps: false,
};

describe("the demo's words are the code-era words, byte for byte", () => {
  it("holds every mix of what is on here, and every place", () => {
    expect(before.cases).toHaveLength(64);
    for (const { abilities, place, note } of before.cases) {
      expect(
        demoPlan(
          seedPrompts,
          demoSteps({ ...nothingOn, ...abilities }, false),
          {
            // Each as slot text where it is read, as the guide makes them (PRG210, PRG297).
            city:
              place.city === undefined ? undefined : slotFromClock(place.city),
            country:
              place.country === undefined
                ? undefined
                : slotFromControlPlane(place.country),
          }
        )?.text ?? null
      ).toBe(note);
    }
  });

  it("names the place as the code did where none is known", () => {
    const unknown = before.cases.find(
      ({ abilities, place }) =>
        abilities.pictures &&
        place.city === undefined &&
        place.country === undefined
    );
    expect(unknown?.note).toContain("street scene in where they are,");
    // Each step's own words for no place, since the merge with the registry release (PRG210, PRG297).
    expect(
      seedPrompts.text("note/demo.picture-somewhere", { number: 1 }).text
    ).toContain("street scene in where they are,");
  });
});
