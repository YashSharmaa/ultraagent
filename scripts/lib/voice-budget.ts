/**
 * A stop on what a development run may spend on ElevenLabs, which bills by character spoken and
 * by second heard rather than by token, so `live-budget` cannot see it (decision VOX5). The count
 * lives in one file under the run's own state folder, so every run adds to the same total and a
 * second run cannot start the allowance again. Past either limit nothing else goes out.
 *
 *   VOICE_BUDGET_FILE   where the count is kept (required: a run with nowhere to count spends nothing)
 *   VOICE_BUDGET_CHARS  characters of speech, 5000 by default
 *   VOICE_BUDGET_SECONDS seconds of transcription, 300 by default
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";

const countSchema = z.object({
  chars: z.number().nonnegative(),
  seconds: z.number().nonnegative(),
  calls: z.array(
    z.object({
      at: z.string(),
      kind: z.enum(["speech", "transcribe"]),
      amount: z.number(),
      label: z.string(),
    })
  ),
});
type Count = z.infer<typeof countSchema>;

class VoiceBudgetReached extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceBudgetReached";
  }
}

function limitFrom(raw: string | undefined, fallback: number) {
  const value = Number(raw);
  return raw !== undefined &&
    raw.trim() !== "" &&
    Number.isFinite(value) &&
    value >= 0
    ? value
    : fallback;
}

export function openVoiceBudget(input: {
  readonly file: string | undefined;
  readonly limitChars?: number;
  readonly limitSeconds?: number;
}) {
  if (input.file === undefined || input.file.trim() === "") {
    throw new VoiceBudgetReached(
      "VOICE_BUDGET_FILE is not set, so nothing can be counted and nothing goes out."
    );
  }
  const file = input.file;
  const limitChars =
    input.limitChars ??
    limitFrom(readEnvironmentVariable("VOICE_BUDGET_CHARS"), 5000);
  const limitSeconds =
    input.limitSeconds ??
    limitFrom(readEnvironmentVariable("VOICE_BUDGET_SECONDS"), 300);
  const read = (): Count =>
    existsSync(file)
      ? countSchema.parse(JSON.parse(readFileSync(file, "utf8")))
      : { chars: 0, seconds: 0, calls: [] };
  const write = (count: Count) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(count, null, 1)}\n`);
  };
  return {
    limitChars,
    limitSeconds,
    spent: read,
    /** Books the characters first, so a call that fails half way still counts. */
    speech(chars: number, label: string) {
      const count = read();
      if (count.chars + chars > limitChars) {
        throw new VoiceBudgetReached(
          `Speech would reach ${String(count.chars + chars)} of ${String(limitChars)} characters.`
        );
      }
      write({
        ...count,
        chars: count.chars + chars,
        calls: [
          ...count.calls,
          {
            at: new Date().toISOString(),
            kind: "speech",
            amount: chars,
            label,
          },
        ],
      });
    },
    transcription(seconds: number, label: string) {
      const count = read();
      if (count.seconds + seconds > limitSeconds) {
        throw new VoiceBudgetReached(
          `Transcription would reach ${(count.seconds + seconds).toFixed(1)} of ${String(limitSeconds)} seconds.`
        );
      }
      write({
        ...count,
        seconds: count.seconds + seconds,
        calls: [
          ...count.calls,
          {
            at: new Date().toISOString(),
            kind: "transcribe",
            amount: seconds,
            label,
          },
        ],
      });
    },
    summary() {
      const count = read();
      return `ElevenLabs: ${String(count.chars)}/${String(limitChars)} characters spoken, ${count.seconds.toFixed(1)}/${String(limitSeconds)} seconds heard, ${String(count.calls.length)} calls.`;
    },
  };
}
