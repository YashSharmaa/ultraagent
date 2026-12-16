import {
  defineMemoryProvider,
  type MemoryOperationContext,
  type MemoryProvider,
  type MemoryRecallHandler,
  type MemoryScopeContext,
  type MemoryToolsContext,
  type MemoryToolSet,
} from "eve/memory";
import { fileMemory } from "eve/memory/file";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import {
  letGoCandidates,
  longestNote,
  profileMemoryCap,
} from "@core/memory/cap";
import { checkUntil, onTheirClock, stretchStart } from "@core/memory/days";
import type { StretchAsked } from "@core/memory/days";
import { correctEntry, leaningOn } from "@core/memory/edits";
import { localDay, momentUntil, noWords } from "@core/memory/moments";
import { remindBefore } from "@core/memory/remind-before";
import { readsDayFirst } from "@core/actions/values";
import { recallText } from "@core/memory/recall";
import { recalledMessage, recallSession } from "@agent/lib/memory/recall-words";
import {
  entryBody,
  memoryEntries,
  memoryToday,
  parseMemoryDocument,
  plainNote,
  standingNeeds,
} from "@core/rights/memory";
import type { MemoryEntry } from "@core/rights/memory";
import { readsAsHealthFact } from "@core/safety/health";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import controlPlane from "@config/control-plane";
import { reminderOffer } from "@config/settings";
import { ownEntry } from "@core/control-plane/decide";
import { db } from "@db";
import { exchangeStartOf, memoryHighTag } from "@db/services/forgetting";
import {
  takeInWaitingNotes,
  zoneOfWorkspace,
} from "@db/services/memory-documents";
import { bodiesOfTurn } from "@db/services/messaging";
import { withCodedFailure, withoutNul } from "@agent/lib/coded-failure";
import { noteMemorySaved } from "@agent/lib/memory/capture";
import { forgetWhatTheyAsked } from "@agent/lib/memory/forget";
import { whileForgetting } from "@agent/lib/memory/search";
import type { ForgetScope } from "@agent/lib/memory/forget";
import { momentRecallFor } from "@agent/lib/memory/moments";
import {
  keepSavedMoment,
  keepsNoWords,
  splitOn,
} from "@agent/lib/memory/occasions";
import {
  editMemoryDocument,
  memoryBackendFor,
} from "@agent/lib/memory-backend";
import {
  incognitoOn,
  personalMemoryOff,
  turnAttributes,
} from "@agent/lib/messaging/attributes";
import {
  healthReadOnTurn,
  memoryConsentAsking,
  memoryConsentGate,
  noteHealthConsent,
} from "@agent/lib/messaging/health";
import { keepReminderOffer } from "@agent/lib/messaging/offers";
import { recordTag, traceMetric } from "@agent/lib/messaging/trace";
import { resolveModeValue } from "@agent/lib/mode";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const profileSaveMemoryWords = toolWords("tool/profile.save-memory");
const profileCorrectMemoryWords = toolWords("tool/profile.correct-memory");
const profileForgetMemoryWords = toolWords("tool/profile.forget-memory");

export function resolveProfileMemoryScope(context: MemoryScopeContext) {
  if (personalMemoryOff(context.session.auth)) return null;
  const caller = context.session.auth.current;
  const workspaceId = z.string().safeParse(caller?.attributes.workspaceId);
  const scope =
    caller?.principalType === "user" && workspaceId.success
      ? workspaceId.data
      : null;
  return resolveModeValue(context, {
    interactive: scope,
    "scheduled-worker": scope,
  });
}

/**
 * What the framework's save tool was asked to keep. Anything else keeps nothing to show. A
 * check-in they asked for after something that reads as health keeps no words at all (S18), so
 * there is nothing to ask about, and asking would be one more question at a hard time.
 */
const savedText = z
  .looseObject({
    text: z.string(),
    on: z.string().optional().catch(undefined),
    check_in: z.boolean().optional().catch(undefined),
  })
  .transform((saved) => (keepsNoWords(saved) ? noWords : saved.text))
  .catch("");

type MemoryToolInput = Parameters<MemoryToolSet[string]["execute"]>[0];

const savedTextOf = (input: MemoryToolInput) => savedText.parse(input);

const entryNumber = z.number().int().min(0);

function shown(entry: MemoryEntry) {
  return `${String(entry.index)}: ${entry.text}`;
}

const askAboutWhatLeans =
  "These lean on what went, and they are still there. Ask them in one short line whether to keep, change or drop each one, and leave them alone until they say.";

/** Where the owner of a memory scope is, for their own day (MEM-LOCAL-DAY). Undefined is unknown. */
function zoneOfScope(workspaceId: string | undefined, now: number) {
  return workspaceId === undefined
    ? Promise.resolve(undefined)
    : zoneOfWorkspace(db, workspaceId, now);
}

/** Their own words this turn, never what they forwarded or we read, for a check of a day. */
async function ownWordsOfTurn(turnKey: string) {
  const bodies = await bodiesOfTurn(db, turnKey);
  return bodies.map(ownWordsOfBody).join("\n");
}

/** A day already asked about on this turn is saved the second time: B6 asks once, never twice. */
const untilAsked = new Set<string>();
const mostUntilAsked = 500;

function askedOnce(key: string) {
  if (untilAsked.has(key)) return true;
  if (untilAsked.size >= mostUntilAsked) {
    const oldest = untilAsked.values().next();
    if (!oldest.done) untilAsked.delete(oldest.value);
  }
  untilAsked.add(key);
  return false;
}

/**
 * The model's `until`, checked on their clock before anything is kept (MEM-LOCAL-DAY): one past
 * their today is asked about and never saved (C14), since a read would hide it at once and the next
 * write delete it; one that is none of the days their own words this turn name is asked about once
 * (B6). Undefined lets the save go on.
 */
async function untilNotKept(input: {
  readonly until: string;
  readonly auth: MemoryToolsContext["session"]["auth"];
  readonly workspaceId: string | undefined;
}) {
  const now = Date.now();
  const turn = turnAttributes(input.auth);
  const [zone, words] = await Promise.all([
    zoneOfScope(input.workspaceId, now),
    turn === undefined ? "" : ownWordsOfTurn(turn.turnKey),
  ]);
  const checked = checkUntil({
    until: input.until,
    words,
    now,
    zone,
    dayFirst: readsDayFirst(turn?.market),
  });
  if (checked.verdict === "past") {
    return {
      saved: false,
      note: `${input.until} has already gone by on their clock (it is ${checked.today} there), so nothing was saved. Ask them which day they meant, and save it with that day when they say.`,
    };
  }
  if (
    checked.verdict === "differs" &&
    turn !== undefined &&
    !askedOnce(`${turn.turnKey}:${input.until}`)
  ) {
    return {
      saved: false,
      note: `Their words this turn name ${checked.said.join(", ")}, and the end day you gave, ${input.until}, is none of them, so nothing was saved yet. Ask them in one short line which day it ends, then save it with that day. If they already said, such as a number of days from one of those, save it again with the same day.`,
    };
  }
  return undefined;
}

/** Where the framework's save refused one (`memory.save_refused`'s `result`, decision IN12). */
type SaveRefusal = "cap" | "line" | "document";

/**
 * The framework's refusal of a save, by its own words at the version we pin (eve rc.8's
 * `saveMemory`, pinned by `agent/lib/tests/profile-memory-cap.test.ts`): past the cap, a line past
 * its bytes, or a document past its bytes. Anything else is not a refusal and goes on as it was.
 */
function refusalOf(cause: unknown): SaveRefusal | undefined {
  if (!(cause instanceof RangeError)) return undefined;
  if (cause.message.startsWith("Memory would exceed the configured")) {
    return "cap";
  }
  if (cause.message.startsWith("Memory text exceeds the")) return "line";
  if (cause.message.startsWith("Memory document would exceed the")) {
    return "document";
  }
  return undefined;
}

/**
 * A save the framework refused, said back so the model can do the next thing (MEM-CAP). At the
 * cap, code offers what could go, oldest first and never a rule, a health fact, a line others lean
 * on or one with a day, and they choose: nothing goes unasked. Each refusal is counted, so the asks
 * per thousand saves at the cap can be read.
 */
async function refusedSave(
  refusal: SaveRefusal,
  memory: Pick<MemoryToolsContext, "memory">,
  context: Pick<MemoryToolsContext["session"], "auth"> & {
    readonly abortSignal: AbortSignal;
  }
) {
  traceMetric("memory.save_refused", 1, {
    result: refusal,
    market: turnAttributes(context.auth)?.market,
  });
  if (refusal === "line") {
    return {
      saved: false,
      note: "That is too long to keep as one note, so nothing was saved. Save what matters in a sentence or two.",
    };
  }
  const read = await backendFor(memory).read({
    key: memory.memory.scope.key,
    signal: context.abortSignal,
  });
  const offered = read ? letGoCandidates(memoryEntries(read.content)) : [];
  if (offered.length === 0) {
    return {
      saved: false,
      full: true,
      note: "Their memory is full, so this was not kept, and all of it is rules, health facts, lines others lean on or things with a day, which go only when they say. Tell them in one short line and ask what they would let go.",
    };
  }
  return {
    saved: false,
    full: true,
    could_go: offered.map(shown),
    note: "Their memory is full, so this was not kept. Ask them in one short line which of these they would let go. When they say, take it out with profile__remove_memory and save this again. Nothing goes until they choose.",
  };
}

/**
 * Whether a line kept now is a fact about their health, for its `[health]` tag (memory I3): the
 * reading travels with the line, so the tidy, the cap and a withdrawal read what was read when it
 * was kept. The list is the floor; past it, the turn's typed reading (MEM-HEALTH-TYPED, decision
 * TQ3) as the consent gate already read it for these same words, so it costs no second call. A
 * reading that was late or failed asks them, but tags nothing.
 */
async function keptAsHealth(
  words: string,
  saved: string,
  auth: MemoryToolsContext["session"]["auth"]
) {
  if (readsAsHealthFact(words)) return true;
  const turn = turnAttributes(auth);
  return turn === undefined ? false : healthReadOnTurn(turn, saved);
}

/**
 * A day as the offer's line names it: "11 December", or "December 11" where days come second, read
 * from the market here through `readsDayFirst`, so no caller hands it an order of its own (SD1).
 */
function dayWords(day: string, market: string | undefined) {
  return new Intl.DateTimeFormat(readsDayFirst(market) ? "en-GB" : "en-US", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(Date.parse(`${day}T00:00:00Z`));
}

/**
 * What every save with `on` tells the model, a reminder offered or not (SXS2-5, SXS3-5): an
 * occasion is kept as something coming up, which ends after its day, so a date that comes round
 * every year is kept as a plain note too. The step's cold check found it said only beside an
 * offer, and one offer goes a turn, so the second birthday of a message, one under two days or
 * over a year off, or one with no clock known, was gone after this year's day.
 */
const keepYearly =
  "If it comes round every year, such as a birthday, save it once more as a plain note with no on, so it is kept after the day.";

/** What a save's result tells the model where a reminder is offered (the check_bill offer's form). */
const endOnTheOffer = `End your reply with offer, in their language, as its one question: ask nothing else, and a Yes button goes under it. ${keepYearly}`;

/**
 * One reminder offered before an occasion they told us of with its day (`on`, SXS2-5; acceptance
 * scenario 04 of 2026-11-26): a few days ahead of it on their clock (`remindBefore`), kept on
 * the turn as `offer_next` keeps one, so a bare yes sets it with `schedules-create`. Only on their
 * own turn in their own chat, where their clock is known, and once a turn. What the save's result
 * adds for it, or nothing where none was kept.
 */
async function reminderOfferFor(input: {
  readonly on: string | undefined;
  readonly words: string;
  readonly auth: MemoryToolsContext["session"]["auth"];
  readonly workspaceId: string | undefined;
  readonly inChat: boolean;
}) {
  if (input.on === undefined || !input.inChat) return undefined;
  const turn = turnAttributes(input.auth);
  if (turn === undefined || turn.inGroup === true) return undefined;
  const now = Date.now();
  const zone = await zoneOfScope(input.workspaceId, now).catch(() => undefined);
  const { day } = splitOn(input.on);
  const at = remindBefore({
    date: day,
    today: localDay(now, zone),
    zone,
    rule: reminderOffer,
  });
  if (at === undefined) return undefined;
  const line = controlPlane.copy.tasks.reminderOffer.replaceAll(
    "{{day}}",
    dayWords(at.day, turn.market)
  );
  const kept = await keepReminderOffer({
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
    day,
    line,
    slots: {
      at: at.instant,
      prompt: `A reminder, a few days ahead: ${input.words}`,
    },
  });
  return kept === undefined ? undefined : { offer: kept, next: endOnTheOffer };
}

/** The framework's own save, taking what kind of note this is and an end date. */
function kindsAndDates(
  name: string,
  tool: MemoryToolSet[string],
  memory: Pick<MemoryToolsContext, "memory">
): MemoryToolSet[string] {
  if (name !== "save_memory") return tool;
  return registeredTool("tool/profile.save-memory", {
    inputSchema: z.strictObject({
      text: z.string().min(1),
      kind: z
        .enum(["said", "rule", "inferred"])
        .optional()
        .describe(profileSaveMemoryWords.parameter("kind")),
      relies_on: z
        .array(entryNumber)
        .max(5)
        .optional()
        .describe(profileSaveMemoryWords.parameter("relies_on")),
      until: formats
        .isoDate()
        .optional()
        .describe(profileSaveMemoryWords.parameter("until")),
      on: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/u)
        .optional()
        .describe(profileSaveMemoryWords.parameter("on")),
      check_in: z
        .boolean()
        .optional()
        .describe(profileSaveMemoryWords.parameter("check_in")),
      // A standing need, by its tag in the line, which a job's worker is handed (SXS2-P1-5).
      need: z
        .enum(standingNeeds)
        .optional()
        .describe(profileSaveMemoryWords.parameter("need")),
    }),
    execute: async (
      { text, kind, relies_on: reliesOn, until, on, check_in: checkIn, need },
      context
    ) => {
      const words = plainNote(text);
      // A moment is kept from someone in the chat, never by a job running alone.
      const inChat = resolveModeValue(context, { interactive: true }) === true;
      if (on !== undefined && (kind ?? "said") === "said" && inChat) {
        const kept = await keepSavedMoment({
          auth: context.session.auth,
          words,
          on,
          checkIn: checkIn === true,
        }).catch(() => "not_a_moment" as const);
        if (
          kept === "kept" ||
          kept === "moved" ||
          kept === "timed" ||
          kept === "duplicate"
        ) {
          if (checkIn === true) {
            return {
              saved: "as something coming up",
              next: `Say in a few words that you will check in after it, that evening or the next morning. ${keepYearly}`,
            };
          }
          // One reminder offered a few days before it, where it is far enough off (SXS2-5).
          const offered = await reminderOfferFor({
            on,
            words,
            auth: context.session.auth,
            workspaceId: workspaceOf(memory),
            inChat,
          });
          return offered === undefined
            ? { saved: "as something coming up", next: keepYearly }
            : { saved: "as something coming up", ...offered };
        }
      }
      // Their words were never asked about, because none were to be kept, so none are kept now.
      if (keepsNoWords({ text, on, check_in: checkIn })) {
        return {
          saved: false,
          note: "Nothing about it is kept, so you cannot check in after it. If you said you would, say plainly that you can't.",
        };
      }
      // An end day the model wrote is checked on their clock first (C14, B6).
      if (until !== undefined) {
        const notKept = await untilNotKept({
          until,
          auth: context.session.auth,
          workspaceId: workspaceOf(memory),
        });
        if (notKept) return notKept;
      }
      const plainKept: Parameters<typeof entryBody>[0] = {
        text: words,
        kind: kind ?? "said",
        reliesOn: reliesOn ?? [],
        earlier: [],
        // A day that could not be real ends nothing, so the note simply has no end.
        until:
          until ??
          (on === undefined
            ? undefined
            : momentUntil(splitOn(on).day) || undefined),
      };
      // What they told us or set, never a guess of ours, is a need of theirs (SXS2-P1-5).
      const kept =
        need !== undefined && kind !== "inferred"
          ? { ...plainKept, need }
          : plainKept;
      let refusal: SaveRefusal | undefined;
      try {
        await tool.execute(
          {
            text: entryBody(
              (await keptAsHealth(words, text, context.session.auth))
                ? { ...kept, health: true }
                : kept
            ),
          },
          context
        );
      } catch (cause) {
        refusal = refusalOf(cause);
        if (refusal === undefined) throw cause;
      }
      if (refusal !== undefined) {
        return refusedSave(refusal, memory, {
          auth: context.session.auth,
          abortSignal: context.abortSignal,
        });
      }
      // A plain save says so: with nothing back, a model told them it "couldn't confirm" three
      // saves that were kept (W10, the acceptance run of 2026-11-20).
      if (kind === "rule") {
        return {
          saved: "as a rule",
          next: "Look over this chat and what you are carrying. If the rule already covers something, say which in one line, as well as saying it is saved. Leave alone whatever it does not cover. It is how they want things handled, and not their yes to spend or send.",
        };
      }
      // An occasion they told us of gets one reminder offered, a few days before it, where it could
      // not be kept as one coming up too (SXS2-5).
      const offered =
        (kind ?? "said") === "said" && checkIn !== true
          ? await reminderOfferFor({
              on,
              words,
              auth: context.session.auth,
              workspaceId: workspaceOf(memory),
              inChat,
            })
          : undefined;
      if (offered !== undefined) return { saved: "yes", ...offered };
      // A note with a day ends after it, so a yearly one is asked for again (SXS3-5).
      return on === undefined
        ? { saved: "yes" }
        : { saved: "yes", next: keepYearly };
    },
  });
}

/** Taken out by its number, for when it is wrong or they said to drop it. What leaned on it is named. */
function namingWhatLeans(
  name: string,
  tool: MemoryToolSet[string],
  context: MemoryToolsContext
): MemoryToolSet[string] {
  if (name !== "remove_memory") return tool;
  const backend = backendFor(context);
  const key = context.memory.scope.key;
  return registeredTool("tool/profile.remove-memory", {
    inputSchema: z.strictObject({ index: entryNumber }),
    execute: async ({ index }, toolContext) => {
      const before = await backend.read({
        key,
        signal: toolContext.abortSignal,
      });
      await tool.execute({ index }, toolContext);
      const leaning = before
        ? leaningOn(memoryEntries(before.content), index)
        : [];
      return leaning.length > 0
        ? {
            removed: true,
            leaning: leaning.map(shown),
            next: askAboutWhatLeans,
          }
        : undefined;
    },
  });
}

/** One entry changed, with what it said kept on it. */
function correctMemory(context: MemoryToolsContext) {
  const backend = backendFor(context);
  const key = context.memory.scope.key;
  return registeredTool("tool/profile.correct-memory", {
    inputSchema: z.strictObject({
      index: entryNumber.describe(profileCorrectMemoryWords.parameter("index")),
      text: z
        .string()
        .min(1)
        .max(longestNote)
        .describe(profileCorrectMemoryWords.parameter("text")),
    }),
    execute: async ({ index, text }, toolContext) => {
      // The old words stop holding on their own day (MEM-LOCAL-DAY).
      const now = Date.now();
      const today = memoryToday(
        now,
        await zoneOfScope(workspaceOf(context), now)
      );
      const result = await withCodedFailure(() =>
        editMemoryDocument(backend, key, toolContext.abortSignal, (content) =>
          correctEntry(content, {
            index,
            text: withoutNul(plainNote(text)),
            today,
          })
        )
      );
      if (result?.tooLong === true) {
        return {
          now: result.before?.text ?? null,
          note: "That is too long to keep as one line, so nothing changed. Say what holds now in a sentence or two.",
        };
      }
      return result?.before
        ? { now: result.after?.text, before: result.before.text }
        : { now: null, note: "There is no entry with that number." };
    },
  });
}

/** A pause this long or more ends an exchange: "forget this conversation" is the one going on. */
const exchangeGapMs = 3 * 60 * 60_000;

const forgetInput = z.strictObject({
  about: z
    .array(z.string().min(2))
    .max(6)
    .optional()
    .describe(profileForgetMemoryWords.parameter("about")),
  indexes: z
    .array(entryNumber)
    .max(20)
    .optional()
    .describe(profileForgetMemoryWords.parameter("indexes")),
  leaning: z
    .array(entryNumber)
    .max(20)
    .optional()
    .describe(profileForgetMemoryWords.parameter("leaning")),
  everything_about: z
    .boolean()
    .optional()
    .describe(profileForgetMemoryWords.parameter("everything_about")),
  this_conversation: z
    .boolean()
    .optional()
    .describe(profileForgetMemoryWords.parameter("this_conversation")),
  since: z
    .union([z.enum(["today", "yesterday"]), formats.isoDate()])
    .optional()
    .describe(profileForgetMemoryWords.parameter("since")),
  since_minutes: z
    .number()
    .int()
    .min(1)
    .max(10_080)
    .optional()
    .describe(profileForgetMemoryWords.parameter("since_minutes")),
});

/**
 * How they asked (B4), with the start of a stretch worked out by code on their clock (decision Z3).
 * A string is a note back to the model where the ask cannot be done as it stands.
 */
async function scopeOfForget(
  input: z.infer<typeof forgetInput>,
  auth: MemoryToolsContext["session"]["auth"],
  workspaceId: string
): Promise<{ readonly scope: ForgetScope } | { readonly note: string }> {
  const now = Date.now();
  if (input.this_conversation === true) {
    const turn = turnAttributes(auth);
    if (!turn) {
      return {
        note: "This only works in a conversation with the person themselves.",
      };
    }
    const [from, zone] = await Promise.all([
      exchangeStartOf(db, {
        conversationId: turn.conversationId,
        now: new Date(now),
        gapMs: exchangeGapMs,
      }),
      zoneOfScope(workspaceId, now),
    ]);
    return {
      scope: {
        kind: "this_conversation",
        from,
        fromOnTheirClock: onTheirClock(from.getTime(), zone),
      },
    };
  }
  const asked: StretchAsked | undefined =
    input.since_minutes === undefined
      ? input.since === undefined
        ? undefined
        : { day: input.since }
      : { minutes: input.since_minutes };
  if (asked !== undefined) {
    const turn = turnAttributes(auth);
    const days =
      ownEntry(controlPlane.markets, turn?.market ?? "")?.retention
        .messagesDays ?? 90;
    const stretch = stretchStart({
      asked,
      now,
      zone: await zoneOfScope(workspaceId, now),
      oldestDays: days,
    });
    if (stretch === undefined) {
      return {
        note: "That day is not one this can start from: it is still to come, or older than anything kept. Ask them which day they meant.",
      };
    }
    return {
      scope: {
        kind: "since",
        from: stretch.from,
        fromOnTheirClock: stretch.onTheirClock,
      },
    };
  }
  if ((input.about ?? []).length === 0) {
    return {
      note: "Pass the words for what they want forgotten, or say it is this conversation or a stretch of time.",
    };
  }
  return {
    scope: {
      kind: input.everything_about === true ? "everything_about" : "it",
    },
  };
}

/** They asked to forget something, which reaches further than one entry. Never a sign-off (B4). */
function forgetMemory(context: MemoryToolsContext) {
  const key = context.memory.scope.key;
  return registeredTool("tool/profile.forget-memory", {
    inputSchema: forgetInput,
    execute: (input, toolContext) =>
      withCodedFailure(async () => {
        const workspaceId = z.string().parse(context.memory.scope.value);
        const asked = await scopeOfForget(
          input,
          toolContext.session.auth,
          workspaceId
        );
        if ("note" in asked) return { forgotten: 0, note: asked.note };
        // Marked as under way, so no ranking brings vectors up to date beside it (SP-R).
        return whileForgetting(workspaceId, () =>
          forgetWhatTheyAsked({
            key,
            auth: toolContext.session.auth,
            backend: backendFor(context),
            workspaceId,
            about: (input.about ?? []).map(withoutNul),
            indexes: input.indexes ?? [],
            leaning: input.leaning ?? [],
            signal: toolContext.abortSignal,
            scope: asked.scope,
            to: toolContext.to,
          })
        );
      }),
  });
}

/** The words a forget names, as its input holds them, or none. */
const forgetWords = z
  .looseObject({ about: z.array(z.string()).min(1) })
  .transform(({ about }) => about.map((word) => withoutNul(word).trim()))
  .catch([]);

/** As much of a name as a question can show. */
const forgetShownChars = 120;

/**
 * A forget that asks names what goes (W10): "Okay to forget Meera?", never "remove this" over
 * nothing on show. Their words in their own scripts follow the first in brackets. Anything else is
 * asked as before.
 */
function forgetNamed(
  otherwise: (asked: {
    readonly callId: string;
    readonly input: MemoryToolInput;
  }) => string
) {
  return (asked: {
    readonly callId: string;
    readonly input: MemoryToolInput;
  }) => {
    if (savedTextOf(asked.input) !== "") return otherwise(asked);
    const [first, ...others] = forgetWords
      .parse(asked.input)
      .filter((word) => word !== "");
    if (first === undefined) return otherwise(asked);
    const named =
      others.length === 0 ? first : `${first} (${others.join(", ")})`;
    const asShown =
      named.length > forgetShownChars
        ? `${named.slice(0, forgetShownChars - 3)}...`
        : named;
    return `Okay to forget ${asShown}?`;
  };
}

/** What nothing may keep on this turn: a job running alone, and anyone who went incognito (B4). */
const keepingTools = new Set(["save_memory", "correct_memory"]);

/**
 * The tools a turn gets. A job running alone recalls and keeps nothing: no save and no remove,
 * since nobody is there to ask, which a scheduled run needs (SEC-SCHEDULED-DENY); a null scope
 * would take recall too. Someone incognito keeps every way to read and forget, and none to keep.
 */
function toolsFor(
  tools: MemoryToolSet,
  input: { readonly interactive: boolean; readonly incognito: boolean }
) {
  return Object.fromEntries(
    Object.entries(tools).filter(([name]) => {
      if (!input.interactive) {
        return name !== "save_memory" && name !== "remove_memory";
      }
      return !(input.incognito && keepingTools.has(name));
    })
  );
}

/** Every memory tool, with the gate a tainted turn has to pass and the ask a health fact gets. */
function gatedMemoryTools(
  tools: MemoryToolSet | null,
  context: MemoryToolsContext
) {
  if (!tools) return tools;
  const interactive = resolveModeValue(context, { interactive: true }) === true;
  // Changing or forgetting by number is for someone in the chat, not for a job running alone.
  const forThem = interactive
    ? {
        correct_memory: correctMemory(context),
        forget_memory: forgetMemory(context),
      }
    : undefined;
  const offered = toolsFor(
    { ...tools, ...forThem },
    { interactive, incognito: incognitoOn(context.session.auth) }
  );
  return Object.fromEntries(
    Object.entries(offered).map(([name, tool]) => {
      const bound = namingWhatLeans(
        name,
        kindsAndDates(name, tool, context),
        context
      );
      return [
        name,
        {
          ...bound,
          approval: {
            request: memoryConsentGate(savedTextOf),
            prompt: forgetNamed(memoryConsentAsking(savedTextOf)),
          },
          execute: async (
            input: MemoryToolInput,
            toolContext: Parameters<MemoryToolSet[string]["execute"]>[1]
          ) => {
            await noteHealthConsent(
              toolContext.session.auth,
              savedTextOf(input)
            );
            const output: unknown = await bound.execute(input, toolContext);
            // A line kept on this turn, for its place in the capture funnel (memory/I6): the
            // framework's own save says nothing, and a refusal here says `saved: false`.
            const turn = turnAttributes(toolContext.session.auth);
            if (
              name === "save_memory" &&
              turn &&
              !notSaved.safeParse(output).success
            ) {
              noteMemorySaved(turn.turnKey);
            }
            return output;
          },
        },
      ];
    })
  );
}

/** A save that kept nothing says so: nothing is noted as kept on its turn. */
const notSaved = z.looseObject({ saved: z.literal(false) });

function workspaceOf(context: Pick<MemoryToolsContext, "memory">) {
  return z.string().safeParse(context.memory.scope.value).data;
}

/** With the turn's market and keyed subject where there is one, so a write's new lines are indexed. */
function backendFor(
  context: Pick<MemoryToolsContext, "memory"> & {
    readonly session?: Pick<MemoryToolsContext["session"], "auth">;
  }
) {
  const turn = context.session
    ? turnAttributes(context.session.auth)
    : undefined;
  return memoryBackendFor(
    workspaceOf(context),
    turn ? { market: turn.market, subjectHash: turn.subjectHash } : undefined
  );
}

/** The framework's file memory, with its cap named rather than left at a default (MEM-CAP). */
function fileMemoryFor(context: Pick<MemoryToolsContext, "memory">) {
  return fileMemory({
    backend: backendFor(context),
    maxCharacters: profileMemoryCap,
  });
}

/** Turns this process has marked, so a second recall in one turn keeps the first mark. */
const marked = new Set<string>();
const mostMarked = 2000;

/**
 * How far their memory had got when this turn began, on the turn's row, so a forget of a stretch
 * of time knows which lines came in during it, whoever wrote them: line numbers only rise (B4).
 * Only a turn in the chat, and only its first recall: a job's or a later one would move the mark
 * past what the turn itself saved.
 */
function markMemoryHigh(
  context: MemoryOperationContext,
  content: string | undefined
) {
  const turn = turnAttributes(context.session.auth);
  if (!turn || resolveModeValue(context, { interactive: true }) !== true) {
    return;
  }
  if (marked.has(turn.turnKey)) return;
  if (marked.size >= mostMarked) {
    const oldest = marked.values().next();
    if (!oldest.done) marked.delete(oldest.value);
  }
  marked.add(turn.turnKey);
  const high =
    content === undefined
      ? -1
      : parseMemoryDocument(content).lastAllocatedIndex;
  recordTag(turn.turnKey, memoryHighTag, String(high));
}

/**
 * What a turn reads about them, sorted by what each line is for. The id is the one the framework
 * uses, so what a session recalled earlier is replaced, including by nothing at all.
 */
async function recalled(context: MemoryOperationContext) {
  const workspaceId = workspaceOf(context);
  const key = context.memory.scope.key;
  if (workspaceId !== undefined) {
    await withCodedFailure(() => takeInWaitingNotes(db, { workspaceId, key }));
  }
  const document = await backendFor(context).read({
    key,
    signal: context.abortSignal,
  });
  markMemoryHigh(context, document?.content);
  if (document === null) return null;
  const entries = memoryEntries(document.content);
  const interactive = resolveModeValue(context, { interactive: true }) === true;
  // Moments near now, for someone in the chat, only where they are on and no warmth hold stands.
  // The lines that best answer their words this turn are ranked from the window's close and named
  // in the turn's note (`beginRanking`, SP-R), so this document is the same from turn to turn
  // unless a line was saved or forgotten, and the vendor's cache holds it (SPB1).
  const moments = interactive
    ? await momentRecallFor(context.session.auth, entries, Date.now()).catch(
        () => undefined
      )
    : undefined;
  // The registry's words, through the door, on the ledger for their conversation first (PRG256).
  const { prompts, ledger } = await recallSession(context.session.auth);
  return {
    messages: [
      await recalledMessage(
        "file-memory-document",
        recallText(prompts, entries, moments),
        ledger
      ),
    ],
  };
}

/**
 * The framework's memory, one document per person, on a backend that knows whose it is. Its
 * scope is what `resolveProfileMemoryScope` says, which is their workspace.
 */
export function ownedFileMemory() {
  return defineMemoryProvider({
    recall: { "turn.started": recalled },
    tools: (context) => {
      const { tools } = fileMemoryFor(context);
      return tools ? tools(context) : Promise.resolve(null);
    },
  });
}

export function preserveProfileMemoryCancellation(provider: MemoryProvider) {
  // eve recalls memory before each turn, outside the history compaction rewrites.
  return defineMemoryProvider({
    ...provider,
    recall: {
      "turn.started": (context) =>
        recallWithCancellationReason(provider.recall["turn.started"], context),
    },
    tools: async (context) =>
      gatedMemoryTools((await provider.tools?.(context)) ?? null, context),
  });
}

async function recallWithCancellationReason<
  Context extends MemoryOperationContext,
>(handler: MemoryRecallHandler<Context>, context: Context) {
  try {
    return await handler(context);
  } catch (error) {
    if (context.abortSignal.aborted) {
      context.abortSignal.throwIfAborted();
    }
    throw error;
  }
}
