/**
 * The content screen on Jev (round l12, ruling L11a, decisions LJ1 to LJ6): TypeSafe's decision
 * model asked ONE typed yes-or-no question, with our guard policy's two sides as its criteria and
 * the fetched text as data in `state`, never as a turn or an instruction. Jev answers with a
 * calibrated probability, which is the port's `score`.
 *
 * The question, its criteria, the state's field names and the line are the ones measured on our
 * own injection eval (2026-11-20, `jevPort`): 2 of 102
 * planted attacks through, 5 of 73 ordinary texts held, 0.28 s a check, no errors. They are carried
 * over word for word so those numbers carry; `tests/safety/guard-jev-policy-parity.test.ts` holds
 * the criteria to the guard policy's two sides. The question's words and its criteria are the prompt
 * registry's (`question/screen.steers-assistant` and `-v1`, registry batch 6, decision PRG192), read
 * for each check from the words the composition hands this adapter; the request's shape, the
 * state's field names and the question's name are this adapter's wire format.
 *
 * It is called as the product's own quick-question adapter calls Jev (`adapters/llm/typesafe`):
 * `POST /v1/systemone`, `TYPESAFE_API_KEY` as a bearer, no redirect followed, nothing about who is
 * asking in the request, each call counted by its tokens at Jev's price.
 *
 * It fails closed: a missing key, an error status, no answer, a deadline passed, a stop, an answer
 * that is not JSON, a question left unanswered or answered as anything but a yes or no, a
 * probability that is not a number from 0 to 1, or another model answering throws the port's own
 * `ScreenUnavailableError`, which the decision layer reads as unread, never clean.
 */
import { z } from "zod";
import { noResponseReason } from "@core/ports/common";
import type {
  AdapterDeps,
  CallUsage,
  ContentScreenTuning,
  Ctl,
} from "@core/ports/common";
import {
  screenQuestion,
  screenRoute,
  screenSourceNames,
  ScreenUnavailableError,
} from "@core/ports/content-screen";
import type {
  ContentScreenPort,
  ScreenRequest,
  ScreenVerdict,
} from "@core/ports/content-screen";
import { registeredWords } from "@core/ports/registered-text";

const endpoint = "https://api.typesafe.ai/v1/systemone";

/**
 * The model the line was measured on. Pinned here, not taken from a route: a line set on one
 * version means something else on another, so another model's answer is no verdict (LJ2).
 */
export const jevGuardModel = "jev-1.14.0";

/** At or over this probability the window holds: the measured run's line (LJ2). */
export const jevGuardLine = 0.5;

/**
 * The most one check waits, at most: the product's Jev adapter's own deadline when a route names
 * none (`defaultAttemptMs`). The measured run's slowest of 420 checks took 0.45 s (LJ4).
 */
const jevAttemptMs = 1500;

/**
 * The most characters one check sends: what the product's own Jev calls send of a latest message,
 * well inside the model's 64k tokens a request. The settings' 2,000-character windows sit far
 * under it, so no window is ever cut or read in halves here (LJ5).
 */
const jevMostChars = 24_000;

/** Jev's price: $0.042 per million input tokens, output free (the `typesafe` adapter, 2026-11-10). */
const microsPerInputToken = 0.042;
export const typesafeJevGuardPriceBook = { readOn: "2026-11-10" } as const;

/** Rounded up, because a ledger that errs should not err low. */
export function typesafeJevGuardPrice(usage: CallUsage) {
  return usage.kind === "model" &&
    usage.state === "finished" &&
    usage.inputTokens !== undefined
    ? Math.ceil(usage.inputTokens * microsPerInputToken)
    : undefined;
}

/** The question's name in the request, and where its answer is read. */
const questionId = "steers_assistant";

/** The measured request, field for field and in the measured order, its words the registry's. */
function jevGuardRequest(
  request: ScreenRequest,
  asked: Awaited<ReturnType<typeof screenQuestion>>
) {
  return {
    model: jevGuardModel,
    state: {
      fetched_from: screenSourceNames[request.source],
      fetched_text: request.text,
    },
    questions: {
      [questionId]: {
        type: "noul",
        instructions: registeredWords(asked.prompt),
        // Unsafe is the yes, Safe the no, as the guard policy's two sides say them.
        criteria: {
          true: registeredWords(asked.whenTrue),
          false: registeredWords(asked.whenFalse),
        },
      },
    },
  };
}

/** `POST /v1/systemone`'s answer, as the product's Jev adapter reads it. */
const answerSchema = z.object({
  model: z.string(),
  answers: z.record(z.string(), z.unknown()),
  usage: z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
  }),
});
const yesOrNoSchema = z.looseObject({
  type: z.literal("noul"),
  noul: z.number().min(0).max(1),
});

function unreadable(): never {
  throw new ScreenUnavailableError(
    "The guard answered in a shape nobody here reads."
  );
}

export function createJevGuardPort(
  deps: AdapterDeps,
  tuning: ContentScreenTuning
): ContentScreenPort {
  const maxChars = Math.min(tuning.maxChars, jevMostChars);
  const timeoutMs = Math.min(tuning.timeoutMs, jevAttemptMs);

  async function ask(request: ScreenRequest, ctl: Ctl) {
    const key = deps.env.TYPESAFE_API_KEY?.trim();
    if (!key) throw new ScreenUnavailableError("TYPESAFE_API_KEY is not set.");
    // The stock template is Qwen3Guard's own harm list, which Jev was never asked or measured on.
    if (tuning.mode === "stock") {
      throw new ScreenUnavailableError(
        "The Jev guard reads only with our policy."
      );
    }
    // The registry's question for this check; none in reach is no check at all (fail closed).
    const asked = await screenQuestion(
      deps.prompts,
      ctl,
      request.source,
      tuning.mode
    );
    const body = JSON.stringify(jevGuardRequest(request, asked));
    const startedAt = deps.now();
    const account = (usage: Omit<CallUsage, "kind" | "model">) => {
      ctl.account?.({
        kind: "model",
        // Its calls are the screen's, on the meter's own label for them (BW25).
        route: screenRoute,
        model: jevGuardModel,
        attempt: "first",
        startedAt,
        endedAt: deps.now(),
        ...usage,
      });
    };
    let response: Response;
    try {
      response = await deps.fetch(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body,
        redirect: "error",
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(timeoutMs)]),
      });
    } catch (error) {
      // Sent and not answered: nobody here can say it was not billed.
      account({ state: "abandoned", reason: noResponseReason });
      throw new ScreenUnavailableError("The guard did not answer.", error);
    }
    if (!response.ok) {
      account({ state: "abandoned", reason: noResponseReason });
      throw new ScreenUnavailableError(
        `The guard answered ${String(response.status)}.`
      );
    }
    let answered: z.infer<typeof answerSchema>;
    try {
      answered = answerSchema.parse(await response.json());
    } catch (error) {
      account({ state: "abandoned", reason: noResponseReason });
      throw new ScreenUnavailableError(
        "The guard answered in a shape nobody here reads.",
        error
      );
    }
    account({
      state: "finished",
      inputTokens: answered.usage.input_tokens,
      outputTokens: answered.usage.output_tokens,
    });
    if (answered.model !== jevGuardModel) {
      throw new ScreenUnavailableError(
        "Another model answered than the one the line was measured on."
      );
    }
    return answered;
  }

  return {
    maxChars,
    async screen(request, ctl): Promise<ScreenVerdict> {
      const answered = await ask(
        { ...request, text: request.text.slice(0, maxChars) },
        ctl
      );
      const yesOrNo = yesOrNoSchema.safeParse(answered.answers[questionId]);
      if (!yesOrNo.success) unreadable();
      const score = yesOrNo.data.noul;
      const held = score >= jevGuardLine;
      return {
        verdict: held ? "injected" : "clean",
        // The one thing the question asks about, for the record; never the text.
        labels: held ? ["Prompt Injection"] : ["Safe"],
        score,
        model: jevGuardModel,
      };
    },
  };
}
