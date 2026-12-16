/**
 * "i have connected", or a picture of the code page, while a connect link of theirs is open or
 * just ended (the founders' test of 2026-11-23, decisions CK2 to CK4, CK7 to CK11, CK20). Code
 * reads where the link stands from state; only then is a typed question asked whether what they
 * sent is about finishing it; and the answer is the one step left, in fixed words, as the turn's
 * one message. Anything else, a question that could not be asked, or a no, goes on to the model as
 * before, under the root's rule on codes as it always was.
 *
 * A code is never taken from a picture (CK3), and no reply here tells anyone to type or send a code
 * they read (CK7): someone who pressed a forwarded link and signed in as themselves sees this
 * person's code, and could show it to them. The only path named is the page's own button, which
 * sends from the presser's own chat; the account the page signed in as is named, masked; and a
 * sign-in that is not theirs is left untapped, to run out by itself (CK20). Nothing here confirms,
 * ends or changes any code.
 *
 * "It's not working", "send the link again" or "Google says it can't authenticate", in any
 * language, with a link of theirs open or just ended and no code waiting from it, is its own
 * question (decision OIB3): one message with one fresh link, made from their own newest link and
 * sent only to this chat, and the one-line tip to open it in Chrome or Safari where they are signed
 * in. A fresh link that cannot be made (the market's gate, no address, no link to renew) answers
 * nothing here, and the turn goes to the model as before (fails closed).
 */
import type { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import type { Ctl } from "@core/ports/common";
import type { ChannelId } from "@core/control-plane/types";
import { connectorProviders } from "@core/ports/connector";
import type { ConnectorProvider } from "@core/ports/connector";
import { asUntrustedData } from "@core/safety/untrusted";
import { connectAskOf, stepLeftLine } from "@core/turn/connect-step";
import {
  connectPictureArtifacts,
  connectPictureQuestions,
  connectStepCacheKey,
  connectWordsArtifacts,
  connectWordsQuestions,
} from "@core/turn/questions";
import { db } from "@db";
import { heldShownAs, newestAppAttemptOf } from "@db/services/app-connections";
import { confirmMinutes, connectStepOf } from "@db/services/confirmations";
import {
  connectLinkMinutes,
  heldAccountShown,
  keyCheckMs,
} from "@db/services/connectors";
import { appNameOf, freshAppLink } from "../apps/connection/connect";
import { freshConnectLink } from "../google-workspace/connect";
import { turnPrompts } from "../registry/turn";
import { codeButtonFor } from "./code-button";
import { logFailure } from "./trace";

type Stack = ReturnType<typeof productionComposition.stackFor>;
type Step = NonNullable<Awaited<ReturnType<typeof connectStepOf>>>;

/** The question waits this long, and then the turn goes on as before. */
const askMs = 4000;
/** A link that ended this long ago is still the one they mean by "done". */
const lapsedMs = 60 * 60_000;
/** A provider's sign-in comes back within this of the press, as its callback takes it (CK9). */
const signInMs = connectLinkMinutes * 60_000;
/** Their words, as far as the question needs them. */
const mostChars = 600;

/**
 * The provider's or app's name, as a person reads it. An app's is read as the person its link is
 * for, from their newest link for it as `freshAppLink` reads it, or, where the sweep has taken that
 * link since it ran out, as the person writing, whose link it is (SXSF-14): a gate that opens only
 * to listed people refuses a read that names nobody (FIXAPPS1), and the line then named the app by
 * its slug, "Your notion account isn't connected yet" (step F's cold check). OLK8 fixed the same
 * line by asking as the person writing, which is the fallback here (SXR3I-3).
 */
async function nameOf(
  userId: string,
  step: Pick<Step, "kind" | "provider" | "market">,
  ctl: Ctl
) {
  if (step.kind === "connector") {
    const provider = connectorProviders.find((one) => one === step.provider);
    return provider === undefined
      ? undefined
      : controlPlane.copy.connect.providers[provider];
  }
  const newest = await newestAppAttemptOf(userId, step.provider).catch(
    (cause: unknown) => {
      logFailure("connect step", cause);
      return undefined;
    }
  );
  return appNameOf(
    step.market,
    step.provider,
    newest?.subjectHash ?? ctl.correlationHash
  ).catch(() => undefined);
}

/**
 * One fresh link for the link they mean, as the turn's one message (OIB3), or undefined where none
 * can be made, so the turn goes on as before.
 */
async function freshLinkOf(input: {
  readonly userId: string;
  readonly channel: ChannelId;
  readonly step: Step;
  readonly stack: Stack;
  readonly ctl: Ctl;
}) {
  const { step } = input;
  if (step.kind === "app") {
    return freshAppLink({
      userId: input.userId,
      app: step.provider,
      channel: input.channel,
    });
  }
  const provider: ConnectorProvider | undefined = connectorProviders.find(
    (one) => one === step.provider
  );
  if (provider === undefined) return undefined;
  return freshConnectLink({
    userId: input.userId,
    provider,
    channel: input.channel,
    connectable: () => input.stack.connectable(provider, input.ctl),
  });
}

/** Whose account a waiting code's sign-in was, as its page named it; undefined if unknown. */
async function accountOf(userId: string, step: Step) {
  if (step.stage !== "code" || step.heldId === undefined) return undefined;
  const shown =
    step.kind === "connector"
      ? heldAccountShown(userId, step.heldId)
      : heldShownAs(userId, step.heldId);
  return shown.catch((cause: unknown) => {
    logFailure("connect step", cause);
    return undefined;
  });
}

/**
 * Whether a link of theirs is open or just ended, from state alone, with no model: so a sincere
 * answer on the same inbound can ride into the step-left message (CK10).
 */
export async function connectStepOpen(userId: string, now: Date) {
  return (
    (await connectStepOf(db, {
      userId,
      now,
      lapsedMs,
      signInMs,
      keyCheckMs,
    }).catch(() => undefined)) !== undefined
  );
}

/** The connect step's questions, worded by the turn's view of the registry (decision PRG80). */
async function askConnectStep(
  input: {
    readonly channel: ChannelId;
    readonly photo?:
      | { readonly bytes: Uint8Array; readonly mediaType: string }
      | undefined;
    readonly stack: Stack;
    readonly ctl: Ctl;
  },
  asked: { readonly picture: boolean; readonly state: string }
) {
  const { picture, state } = asked;
  const prompts = await turnPrompts({
    turnKey: input.ctl.trace?.turnKey,
    market: input.ctl.market,
    population: input.ctl.trace?.population,
  });
  const questions = picture
    ? connectPictureQuestions(prompts)
    : connectWordsQuestions(prompts);
  const result = await input.stack.llm.decide(
    {
      route: "triage",
      family: picture ? "picture" : "message",
      channel: input.channel,
      input: [
        {
          role: "user",
          content: [
            { type: "text", text: state },
            ...(input.photo === undefined
              ? []
              : [
                  {
                    type: "image" as const,
                    mediaType: input.photo.mediaType,
                    bytes: input.photo.bytes,
                  },
                ]),
          ],
        },
      ],
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf(
        `${connectStepCacheKey}-${picture ? "picture" : "words"}`,
        picture ? connectPictureArtifacts : connectWordsArtifacts
      ),
    },
    {
      ...input.ctl,
      signal: AbortSignal.timeout(askMs),
      trace: input.ctl.trace && {
        ...input.ctl.trace,
        artifactSet: prompts.set,
      },
    }
  );
  return result.answers;
}

/** The step left, when their message is about finishing a link of theirs; undefined otherwise. */
export async function answerConnectStep(input: {
  readonly userId: string;
  readonly channel: ChannelId;
  readonly ownWords: string;
  readonly photo?:
    | { readonly bytes: Uint8Array; readonly mediaType: string }
    | undefined;
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly now: Date;
}): Promise<string | undefined> {
  const words = input.ownWords.trim();
  if (words === "" && input.photo === undefined) return undefined;
  // State first: with no link of theirs open or just ended, nothing is asked (CK2).
  const step = await connectStepOf(db, {
    userId: input.userId,
    now: input.now,
    lapsedMs,
    signInMs,
    keyCheckMs,
  });
  if (step === undefined) return undefined;
  const name = await nameOf(input.userId, step, input.ctl);
  if (name === undefined) return undefined;
  const picture = input.photo !== undefined;
  const state = asUntrustedData(
    JSON.stringify({
      link: `A link to connect their ${name} account was sent to them in this chat.`,
      message: words.slice(0, mostChars),
    })
  );
  const answers = await askConnectStep(input, { picture, state }).catch(
    (cause: unknown) => {
      // A question that could not be asked, or worded, is never a yes: the model has the turn
      // (fails closed).
      logFailure("connect step", cause);
      return undefined;
    }
  );
  const ask = connectAskOf(answers, { picture });
  if (ask === undefined) return undefined;
  // Trouble with a link and no code waiting from it: one fresh link and the tip (OIB3). With a code
  // waiting, its sign-in worked, so the step left is the page's own, as for "done".
  if (ask === "trouble" && step.stage !== "code") {
    return freshLinkOf({
      userId: input.userId,
      channel: input.channel,
      step,
      stack: input.stack,
      ctl: input.ctl,
    }).catch((cause: unknown) => {
      logFailure("connect step", cause);
      return undefined;
    });
  }
  const [button, account] = await Promise.all([
    step.stage === "code" || step.stage === "link"
      ? codeButtonFor(input.userId)
      : Promise.resolve(false),
    accountOf(input.userId, step),
  ]);
  return stepLeftLine(controlPlane.copy.connect, {
    stage: step.stage,
    button,
    name,
    picture,
    account,
    byKey: step.byKey,
    minutes: confirmMinutes,
  });
}
