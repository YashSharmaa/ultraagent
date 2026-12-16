/**
 * Test 8's voice note is made on this machine (macOS `say`, then Opus by ffmpeg). A machine that
 * cannot make it cannot test the voice note: that is the replay's fault, never the product's
 * (decision BOC5). Before, the scenario went on with "(no voice note: ...)" in place of a reply,
 * and the two voice points were scored as the product's misses.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { makeVoiceNote, VoiceNoteUnmade } from "../acceptance-voice";

const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "acceptance-voice-"));
  folders.push(made);
  return made;
};
afterEach(() => {
  for (const each of folders.splice(0)) {
    rmSync(each, { recursive: true, force: true });
  }
});

const canSpeak =
  existsSync("/usr/bin/say") &&
  spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

describe("test 8's voice note (BOC5)", () => {
  it("throws, never returns nothing, where the speech command is missing", () => {
    expect(() =>
      makeVoiceNote({
        speech: join(folder(), "no-such-say"),
        words: "Remind me on Wednesday at 3.",
        folder: folder(),
      })
    ).toThrow(VoiceNoteUnmade);
  });

  it("throws where the speech cannot be made into a voice note", () => {
    expect(() =>
      makeVoiceNote({
        speech: "/usr/bin/true",
        words: "Remind me on Wednesday at 3.",
        folder: folder(),
      })
    ).toThrow(VoiceNoteUnmade);
  });

  it.runIf(canSpeak)(
    "makes an Ogg voice note from the words on this machine",
    () => {
      const note = makeVoiceNote({
        speech: "/usr/bin/say",
        words: "Remind me on Wednesday at 3.",
        folder: folder(),
      });
      expect(new TextDecoder().decode(note.slice(0, 4))).toBe("OggS");
    },
    30_000
  );
});
