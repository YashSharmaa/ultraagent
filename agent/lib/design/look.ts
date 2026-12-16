/**
 * The render-and-look check (field round 1, B3; decisions DLT6 to DLT9): typed questions to the
 * decision layer over pictures a send already drew, such as a hosted page's card and pictures, so
 * it adds no render of its own. Code decides from the answers (`lookVerdict`): a finding needs a
 * sure yes, "looked and fine" needs every yes unlikely, and anything in between is drawn again once
 * and then ships unclaimed, since the hard lint has already passed it. A look that fails or runs
 * late is no answer, never a finding.
 */
import type { productionComposition } from "@compose/production";
import { designVerify } from "@config/settings";
import type { ChannelId } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import { lookCacheKey, lookQuestions, lookVerdict } from "@core/design/verify";
import { turnPrompts } from "@agent/lib/registry/turn";
import type { LookAnswer, LookVerdict } from "@core/design/verify";
import { logFailure } from "../messaging/trace";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** The look's answers, or undefined where it is off, failed or ran late. */
export async function askLook(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly channel?: ChannelId | undefined;
  readonly pictures: readonly Uint8Array[];
}): Promise<readonly LookAnswer[] | undefined> {
  if (!designVerify.look.enabled || input.pictures.length === 0)
    return undefined;
  try {
    // A registry this process cannot read is a look that failed: it ships unlooked, as before.
    const prompts = await turnPrompts({
      turnKey: input.ctl.trace?.turnKey,
      market: input.ctl.market,
    });
    const questions = lookQuestions(prompts);
    const result = await input.stack.llm.decide(
      {
        route: "triage",
        family: "picture",
        channel: input.channel,
        input: [
          {
            role: "user",
            content: [
              // The line before the pictures, the registry's words (PRG214).
              { type: "text", text: prompts.text("note/look.drawn").text },
              ...input.pictures.slice(0, 4).map((bytes) => ({
                type: "image" as const,
                mediaType: "image/png",
                bytes,
              })),
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: lookCacheKey(prompts),
      },
      { ...input.ctl, signal: AbortSignal.timeout(designVerify.look.timeoutMs) }
    );
    return result.answers.map((answer) => ({
      id: answer.id,
      yes: answer.value === true,
      probability: answer.probability,
      refused: answer.refused,
    }));
  } catch (cause) {
    logFailure("design look", cause);
    return undefined;
  }
}

/**
 * Looks over what `draw` makes, drawing again once where the answer sat in between, and hands back
 * the last drawing with the verdict, so the send uses exactly the pictures that were judged.
 */
export async function lookedAt<T>(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly channel?: ChannelId | undefined;
  readonly draw: () => Promise<T>;
  readonly picturesOf: (drawn: T) => readonly Uint8Array[];
}): Promise<{ readonly drawn: T; readonly verdict: LookVerdict }> {
  let recapturesLeft = designVerify.look.recaptures;
  let drawn = await input.draw();
  for (;;) {
    const pictures = input.picturesOf(drawn);
    /* oxlint-disable-next-line eslint/no-await-in-loop -- Each look waits on the drawing before it. */
    const answers = await askLook({ ...input, pictures });
    const verdict = lookVerdict(answers, recapturesLeft, designVerify.look);
    if (verdict.verdict !== "recapture") return { drawn, verdict };
    recapturesLeft -= 1;
    /* oxlint-disable-next-line eslint/no-await-in-loop -- Drawn again only after the look asked. */
    drawn = await input.draw();
  }
}
