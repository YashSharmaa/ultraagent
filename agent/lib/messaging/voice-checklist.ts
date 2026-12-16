/**
 * A voice note that lists several things becomes one checklist whose rows run at once (bet C3,
 * VO-03, decisions AC6 and AC7). "kal plumber ko call karna hai, bijli ka bill bharna hai, mummy ko 7
 * baje yaad dilana, aur Saturday ke liye 4 logon ka table book kar do" comes back as one message with
 * four rows: the reminder set, the table search under way as its own errand, the plumber with
 * [Remind me] and [Find one nearby], the bill waiting for the bill. Rows tick in place as each ends.
 *
 * The decision layer says whether it is a list and what kind each row is; one model call splits it
 * into rows, because that takes words. A word the transcriber was unsure of goes to a model instead,
 * which asks (VL4). Nothing that commits them starts here.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { voiceChecklist, startsAtOnce } from "@core/actions/voice";
import type { SpokenRow } from "@core/actions/voice";
import { ownEntry } from "@core/control-plane/decide";
import {
  checklistCopy,
  checklistTag,
  drawChecklist,
  withRowState,
} from "@core/living/checklist";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { Checklist } from "@core/living/checklist";
import type { DecideQuestion } from "@core/ports/llm";
import { asUntrustedData } from "@core/safety/untrusted";
import {
  anythingIn,
  anythingInCacheKey,
  anythingInThresholds,
  chosenKind,
  voiceListArtifacts,
  voiceListQuestions,
  voiceRowArtifact,
  voiceRowKinds,
  voiceRowQuestions,
  yesFrom,
} from "@core/turn/questions";
import type { VoiceRowKind } from "@core/turn/questions";
import { db } from "@db";
import { keepActionCard, saveActionCard } from "@db/services/action-cards";
import {
  markBurstDispatched,
  openConversationTurn,
  settleConversationTurn,
} from "@db/services/messaging";
import { productionComposition } from "@compose/production";
import {
  jsonIn,
  setCardReminder,
  showActionCard,
  startRowJob,
} from "./action-cards";
import type { CardBurst } from "./action-cards";
import { sendRiders } from "./delivery";
import { logFailure, traceMetric } from "./trace";
import { heldAsGroup } from "./group-calls";
import { callPrompts } from "@agent/lib/registry/call";
import { turnPrompts } from "../registry/turn";

/** The decision layer's answer, before a model is asked to split anything. */
const askMs = 2500;
/** The split, on a route that writes words. */
const splitMs = 12_000;
const mostRows = 6;
/** Fewer words than this is one thing, however it is said: a pre-filter, never a verdict. */
const shortestListWords = 6;

const splitSchema = z.object({
  rows: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(120),
        english: z.string().trim().min(1).max(240),
        when: z.string().trim().max(60).optional(),
      })
    )
    .min(2)
    .max(mostRows),
});

/** One request: is it a list, and what kind is each line. Undefined when late or failed. */
async function decide(
  input: CardBurst,
  asked: {
    /** The questions' seeds, which the turn's view of the registry words (decision PRG80). */
    readonly artifacts: readonly string[];
    readonly questions: (prompts: RegistryView) => readonly DecideQuestion[];
  },
  state: Readonly<Record<string, string>>
) {
  try {
    // One view for the turn: a registry this process cannot read fails as the call does.
    const prompts = await turnPrompts({
      turnKey: input.ctl.trace?.turnKey,
      market: input.ctl.market,
      population: input.ctl.trace?.population,
    });
    const questions = asked.questions(prompts);
    const result = await input.stack.llm.decide(
      {
        route: "triage",
        family: "message",
        channel: input.conversation.channel,
        input: [
          {
            role: "user",
            content: [
              { type: "text", text: asUntrustedData(JSON.stringify(state)) },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf(
          `${anythingInCacheKey}-voice`,
          asked.artifacts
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
  } catch (cause) {
    logFailure("voice list", cause);
    return undefined;
  }
}

/** The note split into rows by a model, in their words and in English, held to a schema. */
async function splitNote(input: CardBurst, heard: string) {
  try {
    const result = await input.stack.llm.complete(
      {
        route: "coordinator",
        maxOutputTokens: 600,
        // A group's voice note stays on OpenAI alone (BV1, MFV3).
        inGroup: await heldAsGroup(input.conversationId),
        messages: [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: (await callPrompts(input.ctl)).text(
                  "system/voice-checklist",
                  { most_rows: mostRows }
                ),
              },
            ],
          },
          {
            role: "user",
            content: [{ type: "text", text: asUntrustedData(heard) }],
          },
        ],
      },
      { ...input.ctl, signal: AbortSignal.timeout(splitMs) }
    );
    return jsonIn(result.text, splitSchema)?.rows;
  } catch (cause) {
    logFailure("voice split", cause);
    return undefined;
  }
}

async function checklistOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.features.voiceChecklist === true;
}

/**
 * The checklist for a voice note of several things, sent as the turn's one reply with no other
 * model, or "not_mine" and nothing said: then the turn goes to a model as before.
 */
export async function answerWithChecklist(
  input: CardBurst & {
    readonly heard: string;
    /** The transcriber was unsure of a word: a model asks about it instead (VL4). */
    readonly unsure: boolean;
  }
): Promise<"answered" | "not_mine"> {
  const heard = input.heard.trim();
  // A short note is one thing ("remind me at 5"), and costs no question to know it.
  if (
    heard.split(/\s+/u).length < shortestListWords ||
    input.unsure ||
    input.ownWords.trim() !== ""
  ) {
    return "not_mine";
  }
  if (!(await checklistOn(input.market))) return "not_mine";
  const listed = await decide(
    input,
    { artifacts: voiceListArtifacts, questions: voiceListQuestions },
    { heard: heard.slice(0, 3000) }
  );
  if (
    !listed ||
    !yesFrom(listed, anythingIn.voiceList, anythingInThresholds.listFrom)
  ) {
    return "not_mine";
  }
  const rows: readonly SpokenRow[] | undefined = await splitNote(input, heard);
  if (rows === undefined || rows.length < 2) return "not_mine";
  const kindsAnswers = await decide(
    input,
    {
      artifacts: [voiceRowArtifact],
      questions: (prompts) => voiceRowQuestions(prompts, rows.length),
    },
    Object.fromEntries(
      rows.map((row, at) => [`row_${String(at + 1)}`, row.english])
    )
  );
  const kinds: readonly (VoiceRowKind | undefined)[] = rows.map((_, at) =>
    kindsAnswers === undefined
      ? undefined
      : chosenKind<VoiceRowKind>(
          kindsAnswers,
          anythingIn.rowKind(at + 1),
          voiceRowKinds
        )
  );
  const now = Date.now();
  const card = voiceChecklist({
    tag: checklistTag(randomBytes(8)),
    rows,
    kinds,
    now,
    zone: input.zone,
    heading: checklistCopy.voiceHeading,
  });
  const row = await keepActionCard(db, {
    conversationId: input.conversationId,
    userId: input.userId,
    market: input.market,
    channel: input.conversation.channel,
    subjectHash: input.subject,
    source: "voice",
    kind: "voice_list",
    card,
    now,
  });
  await openConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: input.market,
    stages: input.stages,
    tags: { route: "card", triage: "voice_list", card: "voice" },
  });
  // What runs at once runs before the card goes, so the card's first look already shows it moving.
  let started: Checklist = card;
  /* oxlint-disable eslint/no-await-in-loop -- Each row's start is quick, and in the order said. */
  for (const [index, each] of card.rows.entries()) {
    const action = startsAtOnce(each, kinds[index]);
    if (!action) continue;
    if (action.kind === "remind") {
      const when = await setCardReminder(row, action, input.zone).catch(
        (cause: unknown) => {
          logFailure("voice reminder", cause);
          return undefined;
        }
      );
      if (when !== undefined) {
        started =
          withRowState(started, index + 1, {
            state: "done",
            tick: `set for ${when}`,
          }) ?? started;
      }
      continue;
    }
    const job = await startRowJob(row, action, {
      turnKey: input.turnKey,
      stack: input.stack,
    }).catch((cause: unknown) => {
      logFailure("voice job", cause);
      return undefined;
    });
    if (job !== undefined) {
      started =
        withRowState(started, index + 1, {
          state: "running",
          tick:
            job.handle === undefined
              ? "looking now"
              : `looking now, #${String(job.handle)}`,
          taskId: job.taskId,
          errandId: job.errandId,
        }) ?? started;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (started !== card) {
    await saveActionCard(db, {
      id: row.id,
      card: started,
      settled: drawChecklist(started, { buttons: false }).settled,
      now: Date.now(),
    });
  }
  const shown = await showActionCard(row.id, {
    turnKey: input.turnKey,
    inboundId: input.inboundId,
    threadTo: input.threadTo,
  }).catch((cause: unknown) => {
    logFailure("voice checklist", cause);
    return "refused" as const;
  });
  if (shown === "refused") {
    // What started stands, each with its own #n and its own result to come, so no model starts
    // it again: the card goes once the channel takes it, from the sweep.
    logFailure("voice checklist", new Error("The checklist did not go yet."));
  }
  traceMetric("action_card.sent", 1, {
    market: input.market,
    kind: "voice_list",
    id: "voice",
  });
  await markBurstDispatched(db, input.turnKey);
  await settleConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    outcome: "answered",
    settledAt: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("voice turn", cause);
  });
  // What rode this turn while code answered it (a reminder that went off meanwhile) has no answer
  // left to go with, and nothing else ends this turn: it goes now, never dropped (RBC5, LNM3).
  await sendRiders({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
  }).catch((cause: unknown) => {
    logFailure("riders", cause);
  });
  return "answered";
}
