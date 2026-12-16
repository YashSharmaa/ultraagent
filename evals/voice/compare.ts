/**
 * Which transcriber hears each language better (decision VOX3): today's against ElevenLabs'
 * Scribe, on the same made-up clips, scored by the words someone would need (`recallOf`). The
 * pick is per language class, and the newcomer wins a class only when its paired gain's 95%
 * interval leaves 0 out; otherwise today's stays, since a switch needs evidence and staying does
 * not. Pure.
 */
import { z } from "zod";
import { clips } from "./clips";
import type { VoiceClip } from "./clips";
import { measureClips, pairedDifference } from "./measure";

const compareClasses = [
  "hi",
  "en",
  "hinglish",
  "romanised",
  "numbers",
] as const;
type CompareClass = (typeof compareClasses)[number];

export interface CompareClip {
  readonly clip: VoiceClip;
  readonly cls: CompareClass;
  readonly take: "noisy" | "hard";
}

/**
 * The clips the comparison hears: every clip once, in its noisy take. The hard takes are left out
 * to keep inside ElevenLabs' five-minute allowance for development (about 270 seconds of audio).
 */
export function compareClips(): readonly CompareClip[] {
  const seen = new Set<string>();
  const out: CompareClip[] = [];
  const add = (clip: VoiceClip, cls: CompareClass) => {
    if (seen.has(clip.id)) return;
    seen.add(clip.id);
    out.push({ clip, cls, take: "noisy" });
  };
  for (const clip of clips) add(clip, clip.language);
  for (const { clip, kind } of measureClips) add(clip, kind);
  return out;
}

export const compareRowSchema = z.object({
  id: z.string(),
  cls: z.enum(compareClasses),
  vendor: z.enum(["today", "elevenlabs"]),
  recall: z.number(),
  ms: z.number(),
  text: z.string(),
});
export type CompareRow = Readonly<z.infer<typeof compareRowSchema>>;

export interface ClassVerdict {
  readonly cls: CompareClass;
  readonly n: number;
  readonly todayRecall: number;
  readonly elevenlabsRecall: number;
  /** ElevenLabs less today, per clip, with its bootstrap 95% interval. */
  readonly gain: {
    readonly mean: number;
    readonly low: number;
    readonly high: number;
  };
  readonly todayMs: number;
  readonly elevenlabsMs: number;
  readonly pick: "today" | "elevenlabs";
  readonly why: string;
}

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);

export function compareVerdicts(
  rows: readonly CompareRow[]
): readonly ClassVerdict[] {
  return compareClasses.flatMap((cls) => {
    const today = new Map(
      rows
        .filter((row) => row.cls === cls && row.vendor === "today")
        .map((row) => [row.id, row])
    );
    const pairs = rows
      .filter((row) => row.cls === cls && row.vendor === "elevenlabs")
      .flatMap((row) => {
        const other = today.get(row.id);
        return other === undefined ? [] : [[other, row] as const];
      });
    if (pairs.length === 0) return [];
    const gain = pairedDifference(pairs.map(([a, b]) => b.recall - a.recall));
    const pick = gain.low > 0 ? "elevenlabs" : "today";
    const why =
      gain.low > 0
        ? "ElevenLabs hears more of what is needed, and the interval leaves 0 out."
        : gain.high < 0
          ? "Today's hears more of what is needed, and the interval leaves 0 out."
          : "No difference the clips can show, so today's stays.";
    return [
      {
        cls,
        n: pairs.length,
        todayRecall: mean(pairs.map(([a]) => a.recall)),
        elevenlabsRecall: mean(pairs.map(([, b]) => b.recall)),
        gain: { mean: gain.mean, low: gain.low, high: gain.high },
        todayMs: mean(pairs.map(([a]) => a.ms)),
        elevenlabsMs: mean(pairs.map(([, b]) => b.ms)),
        pick,
        why,
      },
    ];
  });
}
