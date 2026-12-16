import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clipFolder, clips, recallOf } from "../clips";
import type { VoiceClip } from "../clips";

const clip: VoiceClip = {
  id: "test",
  language: "hinglish",
  said: "",
  needs: [
    ["मीटिंग", "meeting"],
    ["कैंसल", "cancel"],
    ["क्लाइंट", "client"],
    ["कल", "kal"],
  ],
};

describe("what came back", () => {
  it("counts a word in either script", () => {
    expect(
      recallOf(clip, "यार, कल की meeting cancel करो, मुझे client से बात करनी है।")
    ).toBe(1);
  });

  it("sees made-up English for what it is", () => {
    expect(
      recallOf(
        clip,
        "The does you delete cancel level, which it cliently faster."
      )
    ).toBeLessThan(0.6);
  });

  it("counts nothing heard as nothing", () => {
    expect(recallOf(clip, "")).toBe(0);
  });
});

describe("the clips", () => {
  it("each have something to listen for", () => {
    for (const { needs } of clips) {
      expect(needs.length).toBeGreaterThan(0);
    }
  });

  // The recordings are made locally by whoever runs the measurement and are not in the
  // repository, so this runs only where `make-clips.sh` has made them.
  it.skipIf(!existsSync(clipFolder))(
    "each have both recordings (skipped where evals/voice/audio is not made here)",
    () => {
      for (const { id } of clips) {
        for (const take of ["noisy", "hard"]) {
          expect(
            existsSync(new URL(`../audio/${id}.${take}.ogg`, import.meta.url))
          ).toBe(true);
        }
      }
    }
  );
});
