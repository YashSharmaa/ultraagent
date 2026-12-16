/**
 * Test 8's voice note, made on this machine: the words read by macOS `say`,
 * then made mono Opus at 24 kHz, as Telegram carries a voice note. A machine that cannot make it
 * cannot test the voice note, so it throws, and the replay stamps the run as its own fault
 * (decision BOC5): before, the scenario went on with a placeholder in place of the reply, and the
 * voice points were scored as the product's misses. Nothing here reads a reply.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The voice note could not be made on this machine: the replay's fault, never a product's miss. */
export class VoiceNoteUnmade extends Error {}

export function makeVoiceNote(input: {
  /** The speech command, macOS `say`. */
  readonly speech: string;
  readonly words: string;
  /** Where the spoken file and the note are made; the caller owns and clears it. */
  readonly folder: string;
}) {
  const aiff = join(input.folder, "voice.aiff");
  const voice = join(input.folder, "voice.ogg");
  const spoken = spawnSync(input.speech, ["-o", aiff, input.words], {
    stdio: "ignore",
  });
  if (spoken.status !== 0 || !existsSync(aiff)) {
    throw new VoiceNoteUnmade(
      `the voice note could not be spoken here (${input.speech})`
    );
  }
  const encoded = spawnSync(
    "ffmpeg",
    [
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-i",
      aiff,
      "-ac",
      "1",
      "-ar",
      "24000",
      "-c:a",
      "libopus",
      "-b:a",
      "24k",
      voice,
    ],
    { stdio: "ignore" }
  );
  if (encoded.status !== 0 || !existsSync(voice)) {
    throw new VoiceNoteUnmade(
      "the voice note could not be made into Opus here (ffmpeg)"
    );
  }
  return new Uint8Array(readFileSync(voice));
}
