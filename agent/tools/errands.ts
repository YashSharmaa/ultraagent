/**
 * Errands and offers, from a model's side (decisions ER3, ER6 and ER9). `errand_control` pauses,
 * resumes, cancels or keeps going on any errand by its #n, whatever holds it: the words the door
 * reads with no model ("pause #3") go the same way, so both say the same. `offer_next` keeps an
 * offer a reply makes in its own words as data, with the tool and the values a yes calls, so their
 * yes, its [Yes] button or a thumbs-up brings the turn back to do exactly that (wave 5 leftover 11,
 * LM10). `kept_results` reads what finished errands kept, for "what did you find on Monday?".
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { toolEntryOf } from "@core/control-plane/decide";
import {
  errandByHandle,
  errandHasEnded,
  handleText,
  offerSlotsSchema,
} from "@core/errands/model";
import { jsonMentionsTerms, mentionsTerms } from "@core/memory/edits";
import { db } from "@db";
import { chainPlanSchema } from "@core/errands/plan";
import { personZone } from "@core/turn/timezone/person";
import { errandsOfConversation, resultSetsOf } from "@db/services/errands";
import { keepOffer } from "@db/services/offers";
import { readConversationForProactive } from "@db/services/proactive";
import { planChain, replanChain } from "@agent/lib/errands/conductor";
import { modelPlanWords } from "@agent/lib/errands/plan-words";
import { askedInTurn } from "@agent/lib/orchestration/start";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import {
  askedToGoOn,
  controlErrand,
  endAsked,
  ownWordsChars,
} from "@agent/lib/errands/control";
import { scheduleOwner } from "@agent/lib/schedules/tools";
import { scheduledJobReach } from "@db/services/scheduled-agent-jobs";
import { feedbackTool, offerFeedback } from "@agent/lib/feedback/offer";
import { errandsOf } from "@agent/lib/errands/views";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { holdsOrUnknown } from "@agent/lib/tool-scope";
import { registeredTool, toolWords } from "@agent/lib/registry/define";
import { turnPrompts } from "@agent/lib/registry/turn";
import {
  changeUnproved,
  endingApproval,
  ownWordsSinceOurReply,
  sessionHasRead,
  zoneOfConversation,
} from "@agent/lib/messaging/taint";
import type { EndingVerb } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import { dayTheyNamedShown, namesWhen } from "@core/safety/when-said";
import type { ErrandKind } from "@core/errands/model";

const errandControlWords = toolWords("tool/errand-control");
const offerNextWords = toolWords("tool/offer-next");
const errandUpdateWords = toolWords("tool/errand-update");

const notHere = {
  done: false,
  note: "This only works in a conversation with the person themselves.",
};

function userIdOf(principalId: string | undefined) {
  return (principalId ?? "").replace(/^better-auth:/u, "");
}

const errandControlInput = z.object({
  errand: z
    .number()
    .int()
    .positive()
    .describe(errandControlWords.parameter("errand")),
  action: z.enum(["pause", "resume", "cancel", "keep_going"]),
  part: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(errandControlWords.parameter("part")),
});

/** What each action does to an errand, as the stopping preset says it (SAF20). */
const errandVerbs = {
  pause: "pause",
  resume: "resume",
  cancel: "cancel",
} as const satisfies Record<string, EndingVerb>;

type ErrandControlInput = z.infer<typeof errandControlInput>;
type ErrandControlPolicy = ReturnType<
  typeof endingApproval<ErrandControlInput>
>;
type ErrandControlCall = Parameters<ErrandControlPolicy["request"]>[0];

/** Whose errands a call on this turn reaches. */
function ownerOf(turn: TurnAttributes, principalId: string | undefined) {
  return {
    conversationId: turn.conversationId,
    userId: userIdOf(principalId),
    channel: turn.channel,
    market: turn.market,
    subjectHash: turn.subjectHash,
  };
}

/**
 * What schedules-update gives a new time, new words or new instructions, by the id the note shows
 * (RMV2, RMV6).
 */
const movedBySchedule: ReadonlySet<ErrandKind> = new Set([
  "reminder",
  "routine",
]);

/**
 * A pause, a cancel, a resume or a keep going of a whole, still-open reminder or routine, decided by
 * a typed reading of their own words since our last reply, never by which words they used (RMV5,
 * RDF4). A pause or a cancel: where their words name a time (`namesWhen`, a pre-filter only), or
 * the session has read anything, it is read whether they ask to end or pause it (`endAsked`). Read
 * as asking, it goes to the stopping preset as before, whose words for the verb schedules-update
 * reads too (RDF8). Read as not asking where they named a time (a new time, new words, something
 * else), it goes back to the model as a refusal naming the schedule's own change and its id, so it
 * corrects itself on the same turn and nothing is paused.
 * Anything else asks them: an end their words do not show they asked for is neither done unasked
 * nor refused. A resume, or a keep going of one that is paused, on a session that has read
 * anything, or of a routine that may act on any session, goes on only where their words were read
 * as asking for it to go on (`askedToGoOn`); else it asks. A #n alone proves nothing: it only says
 * which one. A turn that read nothing goes as before, and a read that fails asks.
 */
async function changeSentBack(
  call: ErrandControlCall
): Promise<
  | "user-approval"
  | { readonly type: "denied"; readonly reason: string }
  | undefined
> {
  const input = call.toolInput;
  // A part is one of a job's: for a reminder or a routine it is the whole, and proved as one (RDF4).
  if (input === undefined) return undefined;
  const turn = turnAttributes(call.session.auth);
  if (!turn) return undefined;
  const { auth } = call.session;
  let read;
  try {
    const errand = errandByHandle(
      await errandsOf(ownerOf(turn, auth.current?.principalId)),
      input.errand
    );
    if (
      !errand ||
      !movedBySchedule.has(errand.kind) ||
      errandHasEnded(errand.state)
    ) {
      return undefined;
    }
    // A part of a reminder or a routine is the whole of it, so its question names the whole.
    if (input.part !== undefined) wholeAsked(call.callId);
    const [own, hasRead] = await Promise.all([
      ownWordsSinceOurReply(turn),
      sessionHasRead(auth),
    ]);
    read = {
      own: own.slice(0, ownWordsChars),
      errand,
      hasRead: hasRead === true,
    };
  } catch (cause) {
    logFailure("errand change", cause);
    return changeUnproved(auth, call.callId);
  }
  const { own, errand, hasRead } = read;
  if (
    input.action === "resume" ||
    (input.action === "keep_going" && errand.state === "paused")
  ) {
    const mayAct =
      errand.kind === "routine" && !(await onlyReads(call, errand.sourceId));
    if (!hasRead && !mayAct) return undefined;
    return (await askedToGoOn(turn, handleLabel(errand), own))
      ? undefined
      : changeUnproved(auth, call.callId);
  }
  if (input.action !== "pause" && input.action !== "cancel") return undefined;
  const timeNamed = namesWhen(own);
  if (!timeNamed && !hasRead) return undefined;
  let prompts;
  try {
    // In the registry's words, from the turn's own view (RMV3, RMV5).
    prompts = await turnPrompts({ turnKey: turn.turnKey, market: turn.market });
  } catch (cause) {
    logFailure("errand change", cause);
    return changeUnproved(auth, call.callId);
  }
  const asked = await endAsked(turn, prompts, own);
  if (asked === "yes") return undefined;
  // With no time named there is no change of time to send back to, so a no asks too, saying why.
  if (!timeNamed) return changeUnproved(auth, call.callId);
  if (asked === "unsure") {
    await noteDayAsked(call.callId, turn, own, input.action);
    return "user-approval";
  }
  try {
    const reason = prompts.text("note/errands.time-not-ended", {
      errand: errand.handle,
      action: input.action,
      id: errand.sourceId,
    }).text;
    return { type: "denied", reason };
  } catch (cause) {
    // The note cannot be worded: nothing is refused on no words, and they are asked.
    logFailure("errand change", cause);
    return "user-approval";
  }
}

/** The errand as its card shows it: its #n and what it reminds or does (RDF4). */
function handleLabel(errand: {
  readonly handle: number;
  readonly label: string;
}) {
  return `${handleText(errand.handle)} ${errand.label}`;
}

/**
 * Whether the routine this call names runs with reads alone (RV-2), read from the stored job as
 * `storedUpdateReach` reads it; a read that fails, or a job not found, may act.
 */
async function onlyReads(call: ErrandControlCall, id: string) {
  const turn = turnAttributes(call.session.auth);
  if (!turn) return false;
  try {
    const owner = scheduleOwner({
      session: { id: turn.conversationId, auth: call.session.auth },
    });
    const job = await scheduledJobReach(owner.scope, owner.conversation, id);
    return job?.onlyReads === true;
  } catch (cause) {
    logFailure("errand reads only", cause);
    return false;
  }
}

/**
 * The day they named, put into the question an unsure reading asks, by call (RTW3): the framework
 * asks for the question straight after the approval, in this process, with no way to pass it along,
 * as `noteWhyHeld` does. A few hundred at most; only a question with less to say comes of one
 * going missing.
 */
const dayAsked = new Map<string, string>();
const dayAskedLimit = 500;

/**
 * The calls naming a part of a reminder or a routine, which acts on the whole of it (RDF10), so its
 * question names the whole and never "part N of #n"; kept as `dayAsked` is, and as few.
 */
const askedWhole = new Set<string>();

function wholeAsked(callId: string) {
  askedWhole.add(callId);
  const oldest = askedWhole.values().next().value;
  if (askedWhole.size > dayAskedLimit && oldest !== undefined) {
    askedWhole.delete(oldest);
  }
}

/**
 * What the question adds where the reading of their words is unsure (RTW3): the day they named,
 * as they can check it, and what a yes does with it, since a pause holds it until they turn it back
 * on and never comes back by itself on that day. Nothing where they named no day, or a read fails.
 */
async function noteDayAsked(
  callId: string,
  turn: TurnAttributes,
  own: string,
  action: "pause" | "cancel"
) {
  try {
    const day = dayTheyNamedShown(
      own,
      Date.now(),
      await zoneOfConversation(turn.conversationId)
    );
    if (day === undefined) return;
    dayAsked.set(
      callId,
      action === "pause"
        ? `You named ${day}, and it stays paused until you turn it back on.`
        : `You named ${day}, and it would end now, for good.`
    );
    const oldest = dayAsked.keys().next().value;
    if (dayAsked.size > dayAskedLimit && oldest !== undefined) {
      dayAsked.delete(oldest);
    }
  } catch (cause) {
    logFailure("errand day asked", cause);
  }
}

/**
 * The stopping preset, with an end their words were read as not asking for decided first (RMV3,
 * RMV5), and an unsure reading's question naming the day they said (RTW3).
 */
function changeFirst(policy: ErrandControlPolicy): ErrandControlPolicy {
  const { probe } = policy;
  // A call's day is only ever this asking's: one an earlier asking of the same call left is gone.
  const sentBack = (call: ErrandControlCall) => {
    dayAsked.delete(call.callId);
    askedWhole.delete(call.callId);
    return changeSentBack(call);
  };
  return {
    ...policy,
    request: async (call) => (await sentBack(call)) ?? policy.request(call),
    probe:
      probe === undefined
        ? undefined
        : async (call) => (await sentBack(call)) ?? probe(call),
    prompt: (call) => {
      const { errand, action } = call.input;
      const asked = policy.prompt(
        askedWhole.delete(call.callId)
          ? { ...call, input: { errand, action } }
          : call
      );
      const day = dayAsked.get(call.callId);
      dayAsked.delete(call.callId);
      return day === undefined ? asked : `${asked} ${day}`;
    },
  };
}

export const errandControl = registeredTool("tool/errand-control", {
  availableInSubagents: false,
  inputSchema: errandControlInput,
  // A #n does not show who decided to end it: on a turn that read something, pausing, restarting
  // or cancelling is asked unless their own words say so (SAF20, H2). Keep going keeps OJ-4's check.
  approval: changeFirst(
    endingApproval<ErrandControlInput>(
      "errand_control",
      ({ errand, action, part }) =>
        action === "keep_going"
          ? undefined
          : {
              verb: errandVerbs[action],
              what:
                part === undefined
                  ? handleText(errand)
                  : `part ${String(part)} of ${handleText(errand)}`,
            }
    )
  ),
  async execute({ errand: handle, action, part }, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return notHere;
    const owner = ownerOf(turn, context.session.auth.current?.principalId);
    const errands = await errandsOf(owner);
    const errand = errandByHandle(errands, handle);
    if (!errand) {
      return {
        done: false,
        note: `They have no ${handleText(handle)} open or finished lately. Say so in a few words, and offer to look at what is open.`,
      };
    }
    const { plane } = await productionComposition.source.effective();
    const done = await controlErrand({
      owner,
      conversation: turn.conversation,
      errand,
      action,
      part,
      to: context.to,
      copy: plane.copy.errands,
      key: `${turn.turnKey}:reply:errand-${errand.id}`,
      turnKey: turn.turnKey,
      // A model's keep going needs their own words for it (OJ-4).
      turn,
    });
    if (!done.done && done.reason === "not_asked") {
      return { done: false, note: done.line };
    }
    return done.done && action === "keep_going"
      ? {
          done: true,
          note: "It is under way again and they have been told so. You have nothing more to say about it now.",
        }
      : {
          done: done.done,
          line: done.line,
          note: done.done
            ? "Done. Tell them in a few words, as the line says."
            : "Nothing changed. Tell them why in a few words, as the line says.",
        };
  },
});

const offerNext = registeredTool("tool/offer-next", {
  availableInSubagents: false,
  inputSchema: z.object({
    line: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .describe(offerNextWords.parameter("line")),
    tool: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .describe(offerNextWords.parameter("tool")),
    values: offerSlotsSchema
      .optional()
      .describe(offerNextWords.parameter("values")),
    errand: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(offerNextWords.parameter("errand")),
  }),
  async execute({ line, tool, values, errand }, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { kept: false, note: notHere.note };
    // A tool a yes could never reach is no offer at all.
    const { plane } = await productionComposition.source.effective();
    if (toolEntryOf(plane, tool) === undefined || tool === "offer_next") {
      return {
        kept: false,
        note: "That is not a tool you have, so nothing was kept. Make the offer in words only.",
      };
    }
    // A note to our team: its draft is scrubbed and read before it is kept or shown (FBK3, FBK4).
    if (tool === feedbackTool) return offerFeedback(turn, values ?? {});
    const errandRow =
      errand === undefined
        ? undefined
        : (
            await errandsOfConversation(db, {
              conversationId: turn.conversationId,
              endedSince: new Date(Date.now() - 48 * 60 * 60_000),
            })
          ).find((row) => row.handle === errand);
    await keepOffer(db, {
      conversationId: turn.conversationId,
      userId: userIdOf(context.session.auth.current?.principalId),
      market: turn.market,
      channel: turn.channel,
      errandId: errandRow?.id,
      source: "turn",
      action: "tool",
      label: (errandRow?.label ?? line).slice(0, 120),
      line,
      tool,
      slots: values ?? {},
      turnKey: turn.turnKey,
      now: Date.now(),
    });
    return {
      kept: true,
      note: "Kept. End your reply with that offer, in those words; a Yes button goes under it.",
    };
  },
});

const keptResults = registeredTool("tool/kept-results", {
  availableInSubagents: false,
  inputSchema: z.object({
    about: z.string().trim().max(100).optional(),
  }),
  async execute({ about }, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { found: [], note: notHere.note };
    const sets = await resultSetsOf(db, {
      conversationId: turn.conversationId,
      now: Date.now(),
      limit: 20,
    });
    const terms = about
      ? about.split(/\s+/u).filter((word) => word.length >= 3)
      : [];
    const found = sets
      .filter(
        (set) =>
          terms.length === 0 ||
          mentionsTerms(set.label, terms) ||
          jsonMentionsTerms(JSON.stringify(set.picks), terms)
      )
      .slice(0, 5)
      .map((set) => ({
        about: set.label,
        when: set.createdAt.toISOString(),
        picks: set.picks,
        aPlainYesTakes: set.pick,
      }));
    return {
      found,
      note:
        found.length === 0
          ? "Nothing kept matches. Say so in a few words."
          : "These are data from their own results. To take a pick to the step before payment, start_task with kind browser on its page.",
    };
  },
});

/** Where they are, for the times a plan says back and a repeat runs at. */
async function zoneOfTurn(conversationId: string, now: number) {
  const row = await readConversationForProactive(db, conversationId);
  return (row && personZone(row, now).zone) ?? undefined;
}

const planErrand = registeredTool("tool/plan-errand", {
  availableInSubagents: false,
  inputSchema: chainPlanSchema,
  endsTurn: ({ planned }: { readonly planned: boolean }) => planned,
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { planned: false, note: notHere.note };
    const now = Date.now();
    const outcome = await planChain({
      owner: {
        conversationId: turn.conversationId,
        userId: userIdOf(context.session.auth.current?.principalId),
        channel: turn.channel,
        market: turn.market,
        subjectHash: turn.subjectHash,
      },
      conversation: turn.conversation,
      plan: input,
      // The plan's words as the model sent them, and theirs as their turn's record holds them,
      // each framed where it is read (the cold check on batch 7b's fixes, R2).
      words: modelPlanWords(input),
      asked: await askedInTurn(turn),
      zone: await zoneOfTurn(turn.conversationId, now),
      turnKey: turn.turnKey,
      now,
    });
    if (!outcome.planned) {
      return {
        planned: false,
        problems: outcome.problems.map(({ line }) => line),
        note: "Nothing was set up. Fix what these say and call plan_errand again, or ask them the one thing you need to know.",
      };
    }
    return {
      planned: true,
      handle: handleText(outcome.handle),
      note: "It has been said back to them, with Start and No. Say nothing more now.",
    };
  },
});

const errandUpdate = registeredTool("tool/errand-update", {
  availableInSubagents: false,
  inputSchema: z.object({
    errand: z
      .number()
      .int()
      .positive()
      .describe(errandUpdateWords.parameter("errand")),
    plan: chainPlanSchema,
  }),
  endsTurn: ({ planned }: { readonly planned: boolean }) => planned,
  async execute({ errand: handle, plan }, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { planned: false, note: notHere.note };
    const now = Date.now();
    const row = (
      await errandsOfConversation(db, {
        conversationId: turn.conversationId,
        endedSince: new Date(now - 48 * 60 * 60_000),
      })
    ).find((one) => one.handle === handle);
    if (row?.kind !== "chain") {
      return {
        planned: false,
        note: `They have no chain ${handleText(handle)}. To change a job, a watch or a reminder use its own tools; to start a new chain use plan_errand.`,
      };
    }
    const outcome = await replanChain({
      errandId: row.id,
      conversation: turn.conversation,
      plan,
      // The new plan's words as the model sent them, framed where its call is read (R2).
      words: modelPlanWords(plan),
      zone: await zoneOfTurn(turn.conversationId, now),
      turnKey: turn.turnKey,
      now,
    });
    if (!outcome.planned) {
      return {
        planned: false,
        problems: outcome.problems.map(({ line }) => line),
        note: "Nothing changed. Fix what these say and call errand_update again, or ask them.",
      };
    }
    return {
      planned: true,
      handle: handleText(outcome.handle),
      note: "The change has been said back to them, with Start and No. Say nothing more now.",
    };
  },
});

/**
 * `offer_next` rides on every turn of a conversation; the errand tools only where something is
 * carried or was kept. Read once a turn (decision IC2).
 */
export default defineDynamic(async (context) => {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return null;
  const carried = await context.memo(
    ["errands", context.turn?.id ?? null],
    () =>
      holdsOrUnknown(async () => {
        const rows = await errandsOfConversation(db, {
          conversationId: turn.conversationId,
          endedSince: new Date(Date.now() - 48 * 60 * 60_000),
        });
        if (rows.length > 0) return true;
        return (
          (
            await resultSetsOf(db, {
              conversationId: turn.conversationId,
              now: Date.now(),
              limit: 1,
            })
          ).length > 0
        );
      })
  );
  const always = { offer_next: offerNext, plan_errand: planErrand };
  return resolveModeTools(context, {
    interactive: carried
      ? {
          ...always,
          errand_control: errandControl,
          errand_update: errandUpdate,
          kept_results: keptResults,
        }
      : always,
  });
});
