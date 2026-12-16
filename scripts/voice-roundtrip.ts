/**
 * `pnpm voice:roundtrip`: a voice note there and back on ElevenLabs (decision VOX2). Made-up
 * replies, in English, Hindi and romanised Hinglish, are spoken by the adapter as the bot would
 * speak them (the language read from the words by `speechLanguageOf`), checked to be Ogg Opus,
 * and heard back by Scribe. A note passes when what is heard holds the words someone would need,
 * in either script. Nothing here is anyone's message or voice.
 *
 *   VOICE_BUDGET_FILE=<state>/voice-budget.json pnpm voice:roundtrip --out <folder>
 *
 * About 300 characters and 25 seconds of the ElevenLabs allowance.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { elevenlabsVoiceFor } from "@compose/calls";
import { readsAsSaid } from "@core/ports/voice";
import { speechLanguageOf } from "@core/turn/voice-reply";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { recallOf } from "@evals/voice/clips";
import { openVoiceBudget } from "./lib/voice-budget";

export const roundTripReplies = [
  {
    id: "en-booking",
    language: "en",
    said: "Your table for two at Olive Tree is booked for 8:30 tonight. I'll remind you at seven.",
    needs: [
      ["table"],
      ["olive"],
      ["booked", "book"],
      ["8:30", "8.30", "eight thirty", "830"],
      ["remind"],
    ],
  },
  {
    id: "hi-booking",
    language: "hi",
    said: "आपकी टेबल आज रात साढ़े आठ बजे के लिए बुक हो गई है।",
    needs: [
      ["टेबल", "table"],
      ["बुक", "book"],
      ["आठ", "8", "eight"],
      ["रात", "raat", "night"],
    ],
  },
  {
    id: "hinglish-booking",
    language: "hinglish",
    said: "Aapki table aaj raat saadhe aath baje ke liye book ho gayi hai, main saat baje yaad dila dunga.",
    needs: [
      ["table", "टेबल"],
      ["book", "बुक"],
      ["aath", "आठ", "8", "eight"],
      ["yaad", "याद", "remind"],
    ],
  },
] as const;

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

async function main() {
  const budget = openVoiceBudget({
    file: readEnvironmentVariable("VOICE_BUDGET_FILE"),
  });
  const out = option("out") ?? ".";
  mkdirSync(out, { recursive: true });
  const voice = elevenlabsVoiceFor({
    // Scribe hears the note back, whatever the chain uses for people's notes.
    readEnv: (name) =>
      name === "ELEVENLABS_TRANSCRIBE" ? "on" : readEnvironmentVariable(name),
    fetch,
    now: Date.now,
  });
  if (!voice.available)
    throw new Error(`Missing: ${voice.missingEnv.join(", ")}`);
  const { port } = voice;
  const rows = [];
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, under the allowance. */
  for (const reply of roundTripReplies) {
    const ctl = { market: "in", signal: AbortSignal.timeout(60_000) };
    budget.speech(reply.said.length, `roundtrip ${reply.id}`);
    const language = speechLanguageOf(reply.said);
    const started = Date.now();
    const spoken = await port.speak({ text: reply.said, language }, ctl);
    const speakMs = Date.now() - started;
    writeFileSync(join(out, `${reply.id}.ogg`), spoken.bytes);
    const seconds = Math.max(1, (spoken.durationMs ?? 10_000) / 1000);
    budget.transcription(seconds, `roundtrip ${reply.id}`);
    const heard = await port.transcribe(
      {
        audio: {
          bytes: spoken.bytes,
          mediaType: spoken.mediaType,
          durationMs: spoken.durationMs,
        },
      },
      ctl
    );
    const recall = recallOf(
      {
        id: reply.id,
        language: reply.language === "hinglish" ? "hinglish" : reply.language,
        said: reply.said,
        needs: reply.needs,
      },
      heard.text
    );
    const row = {
      id: reply.id,
      language: language ?? { code: "en" },
      mediaType: spoken.mediaType,
      isOgg:
        Buffer.from(spoken.bytes.subarray(0, 4)).toString("latin1") === "OggS",
      bytes: spoken.bytes.length,
      durationMs: spoken.durationMs,
      speakMs,
      heard: heard.text,
      heardLanguage: heard.language,
      unsure: heard.unsure === true,
      recall,
      verbatim: readsAsSaid(reply.said, heard.text),
      pass: recall >= 0.75,
    };
    rows.push(row);
    process.stdout.write(
      `${row.id}: ${row.mediaType} ogg=${String(row.isOgg)} ${String(row.durationMs)} ms, recall ${recall.toFixed(2)}, verbatim ${String(row.verbatim)}\n  heard: ${row.heard}\n`
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  writeFileSync(
    join(out, "roundtrip.json"),
    `${JSON.stringify(rows, null, 1)}\n`
  );
  process.stdout.write(`${budget.summary()}\n`);
  const passed = rows.filter((row) => row.pass && row.isOgg).length;
  process.stdout.write(`passed ${String(passed)}/${String(rows.length)}\n`);
  if (passed !== rows.length) process.exitCode = 1;
}

await main();
