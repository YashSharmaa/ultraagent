/**
 * `pnpm live:voice-reply`: spoken replies on the real speech model, under the live budget (wave 4,
 * D; decisions VR1 to VR8, and FI8, which moved speech to `gpt-realtime-2.1-mini` on the Realtime
 * API before the speech endpoint's models shut down). One reply in English and one in Hinglish go
 * from the text a turn would have sent, through `spokenForm`, `speechLanguageOf` and
 * `renderVoiceReply` on the real gate and adapter, as the Telegram voice note (Ogg Opus) and, for
 * English, the iMessage one (M4A, through the real transcoder). The adapter checks the model's own
 * account of what it said, `renderVoiceReply` hears English back through the real transcriber,
 * and each is then scored here by the words it should have said, which is how "it said the right
 * words in the right language" is checked without a person listening. Nothing is sent to anyone:
 * the notes are written to `$LOCAL_STATE_DIR/voice-live/` to play. About two cents in all.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { renderVoiceReply } from "@core/media/speech";
import { speechLanguageOf, spokenForm } from "@core/turn/voice-reply";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { processEnvironment } from "../shared/environment/process.ts";

const liveBudget = startLiveBudget({
  label: "live:voice-reply",
  estimateUsd: 0.05,
});

const stateDir = processEnvironment().LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error(
    "Set LOCAL_STATE_DIR, so the notes have somewhere of their own."
  );
const out = join(stateDir, "voice-live");
mkdirSync(out, { recursive: true });

/** Each case's market stands at `internal`, as the founders' own does (decision VR2). */
function stackAt(market: string) {
  const validated = validateControlPlane(
    setAtPath(
      controlPlaneTree(controlPlane),
      `markets.${market}.status`,
      "internal"
    )
  );
  if (!validated.ok) throw new Error(validated.issues.join("\n"));
  return createComposition({
    file: validated.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: liveBudget.guard(fetch),
  }).stackFor(market, { asDeployment: true });
}

const telegram = ["audio/ogg", "audio/mpeg", "audio/mp4"];
const imessage = ["audio/x-m4a", "audio/mp4"];

const cases = [
  {
    id: "english",
    market: "us",
    hints: ["en"],
    // What a turn would have sent: a list, a link and an emoji, none of which is said aloud.
    reply:
      "Tomorrow's looking busy 🙂\n1. Dentist at 9:30am\n2. Call with Sam at 3pm\nI'd leave by 9 for the dentist, traffic's bad on Monday mornings.\nhttps://maps.example/route",
    words: [
      ["tomorrow"],
      ["busy"],
      ["dentist"],
      ["call"],
      ["sam"],
      ["leave"],
      ["traffic"],
    ],
    formats: [telegram, imessage],
  },
  {
    id: "hinglish",
    market: "in",
    hints: ["hi", "en"],
    reply:
      "Haan bhai, kal subah 9 baje yaad dila dunga 👍 Aur Meera ka birthday Friday ko hai, gift abhi order kar do toh time pe aa jayega.",
    // Romanised as the transcriber may write them back, Devanagari as it more likely will.
    words: [
      ["kal", "कल"],
      ["subah", "सुबह"],
      ["yaad", "याद"],
      ["meera", "मीरा"],
      ["birthday", "बर्थडे"],
      ["friday", "फ्राइडे"],
      ["gift", "गिफ्ट"],
      ["order", "ऑर्डर"],
    ],
    formats: [telegram],
  },
] as const;

/**
 * A second of speech, high: about 25 audio tokens a second at $20 a million, plus the words in
 * and the heard-back transcription. The socket is not the budget's fetch, so it is noted here.
 */
const speechUsdPerSecond = 0.0008;

let failed = false;
/* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something. */
for (const item of cases) {
  const stack = stackAt(item.market);
  const spoken = spokenForm(item.reply);
  if (!spoken) throw new Error(`${item.id}: nothing to say.`);
  const language = speechLanguageOf(spoken.text);
  for (const formats of item.formats) {
    const ctl = { market: item.market, signal: AbortSignal.timeout(60_000) };
    const startedAt = Date.now();
    const file = await renderVoiceReply(
      { text: spoken.text, formats, language },
      { voice: stack.voice, media: stack.media },
      ctl
    );
    const speakMs = Date.now() - startedAt;
    const seconds = (file.durationMs ?? 0) / 1000;
    liveBudget.noteUsd(seconds * speechUsdPerSecond);
    const path = join(out, `${item.id}-${file.name}`);
    writeFileSync(path, file.bytes);
    const heard = await stack.voice.transcribe(
      {
        audio: { bytes: file.bytes, mediaType: file.mediaType },
        languageHints: item.hints,
      },
      { market: item.market, signal: AbortSignal.timeout(60_000) }
    );
    const said = heard.text.toLowerCase();
    const wanted: readonly (readonly string[])[] = item.words;
    const found = wanted.filter((forms) =>
      forms.some((form) => said.includes(form))
    ).length;
    const recall = found / wanted.length;
    if (recall < 0.75) failed = true;
    process.stdout.write(
      `${JSON.stringify({
        case: item.id,
        bubble: file.name,
        spoken: spoken.text,
        language,
        bytes: file.bytes.length,
        seconds: Number(seconds.toFixed(2)),
        speakMs,
        heardBack: heard.text,
        heardLanguage: heard.language,
        recall: Number(recall.toFixed(2)),
        file: path,
      })}\n`
    );
  }
}
/* oxlint-enable eslint/no-await-in-loop */

if (failed) process.exitCode = 1;
