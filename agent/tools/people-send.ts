/**
 * People messaging's sending tools (PX3, PX4, PX10; review A1, A4, A12, A17, A19, A20; the founder's
 * directions of 2026-11-16 on GIFs and things):
 *
 * - `people-say`: their own words to someone who accepted them, and a reaction GIF made in the code
 *   machine from their own words. Reversible behind the 20 s undo. It goes with no question only
 *   where code proves the words are in their own message this turn (`writtenInOwnWords`, A1), and
 *   then the session's taint and the online step check still ask as for any slot tool. Words the
 *   model wrote ("tell dhruv what we decided about Goa") ask once, with the words shown.
 * - `people-send`: anything else, a file or a made thing of theirs, named in a question built in code
 *   that names each thing and the receiver, every time. A copy someone else sent them never goes on.
 * - `people-forget`: "forget what I sent dhruv" and "forget what yash sent me".
 *
 * Each refuses outside a person's own interactive turn in their direct chat (A4): a scheduled run,
 * a worker, a subagent or a group sends nothing. Every answer is fixed words from code, said in
 * their own chat; the model is only told it was said. Behind `peopleMessaging`, apart from forget.
 */
import type { SessionContext } from "eve/context";
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { people as settings } from "@config/settings";
import { productionComposition } from "@compose/production";
import { messagesScope } from "@core/circles/model";
import { namedInOwnWords, shownAtName } from "@core/circles/names";
import type { PeopleCopy } from "@core/circles/people-copy";
import {
  appNameOf,
  overFileLimit,
  relayGuardOf,
  relayKindOf,
  relayWords,
  thingKindOf,
  thingsNamed,
} from "@core/circles/relay";
import type { RelayGuard, RelayOutcome, RelayThing } from "@core/circles/relay";
import { reactionMoods } from "@core/media/made-gif";
import { originalKindWords, sizeWords } from "@core/media/originals";
import { cardRefusalText } from "@core/safety/card-guard";
import { asUntrustedData } from "@core/safety/untrusted";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { db } from "@db";
import { linksOf, liveScope } from "@db/services/circles";
import { bodiesOfTurn } from "@db/services/messaging";
import { atNameOf } from "@db/services/people";
import {
  firstAttachedAt,
  ownMadeFiles,
  relaysFrom,
  sendAlreadyMade,
} from "@db/services/relays";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { forgetReceivedFrom, forgetSentTo } from "@agent/lib/circles/forget";
import {
  peopleCopy,
  peopleOn,
  peopleSaidNote,
  resolveTarget,
} from "@agent/lib/circles/people";
import type { Target } from "@agent/lib/circles/people";
import { chatOf, sayIn } from "@agent/lib/circles/reach";
import {
  labelOf,
  relayKeyOf,
  relaySendKey,
  relayToList,
  relayToPerson,
  triedBefore,
} from "@agent/lib/circles/relay";
import type { RelayFrom } from "@agent/lib/circles/relay";
import { sendMadeFile } from "@agent/lib/documents/files";
import { listOriginals, readOriginal } from "@agent/lib/media/originals";
import type { KeptOriginal } from "@agent/lib/media/originals";
import { readThroughScreen } from "@agent/lib/messaging/screen";
import { messagingAuthenticator } from "@agent/lib/messaging/attributes";
import { slotApproval } from "@agent/lib/messaging/taint";
import {
  auditLater,
  logFailure,
  traceMetric,
} from "@agent/lib/messaging/trace";
import { noteOwnWords, oneReplyIn } from "@agent/lib/messaging/one-reply";
import { undoneNote, withUndo } from "@agent/lib/messaging/undo";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { scheduledRunIdentity } from "@agent/lib/schedules/identity";
import { turnStack } from "@agent/lib/turn-stack";
import { resolveModeTools, withSwitchOn } from "@agent/lib/turn-tools";
import { makeReactionGifFile } from "./send_reaction_gif";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

/**
 * people-say's and people-send's words name the place as `{{name}}`, which nothing has filled in a
 * tool's words: the model has always read the placeholder as it stands. Their seeds keep those
 * bytes as an enum slot whose one value is the placeholder itself (decision PRG173); naming the
 * product there is a wording change, for a reviewed deploy of the seeds.
 */
const placeAsWritten = { name: "{{name}}" } as const;

const peopleSayWords = toolWords("tool/people-say", placeAsWritten);
const peopleSendWords = toolWords("tool/people-send", placeAsWritten);
const peopleForgetWords = toolWords("tool/people-forget");

type Ctx = ToolContext;
type SessionAuth = SessionContext["session"]["auth"];

const dayMs = 24 * 60 * 60_000;

// Whose turn this is ----------------------------------------------------------------------------

/**
 * A person's own interactive turn in their direct chat (A4): the messaging authenticator is the
 * current caller (not only the one who started it), and no worker, routine or group is in it.
 * Undefined for anything else, which then sends nothing.
 */
function ownTurnOf(auth: SessionAuth) {
  if (auth.current?.authenticator !== messagingAuthenticator) return undefined;
  if (taskWorkerIdentity(auth) || scheduledRunIdentity(auth)) return undefined;
  const found = buyerOf(auth);
  if (!found || found.turn.inGroup === true) return undefined;
  return found;
}

/** The person this turn is for, with their chat, or undefined (A4). */
async function whose(ctx: {
  readonly session: { readonly auth: SessionAuth };
}) {
  const own = ownTurnOf(ctx.session.auth);
  if (!own) return undefined;
  const chat = await chatOf(own.turn.conversationId);
  if (!chat || chat.userId !== own.userId) return undefined;
  return { chat, turn: own.turn, userId: own.userId };
}

type Who = NonNullable<Awaited<ReturnType<typeof whose>>>;

/**
 * Said to the model, not a person, once the fixed words went: that they were this turn's one
 * message, and to add nothing (PX15), in the registry's words.
 */
function saidNote(who: Who | undefined) {
  return peopleSaidNote(
    who === undefined
      ? undefined
      : { turnKey: who.turn.turnKey, market: who.chat.market }
  );
}

/** The two small words a question joins things with. */
function joinWords(copy: PeopleCopy) {
  return { and: copy.thingsAnd, aGif: copy.thingsAGif };
}

/**
 * The copy as it stands now, read with no wait, for a question built where nothing can wait. Words
 * only: before the first read they are the file's, and no switch is ever read this way
 * (control-plane-10; `planeNow` in `agent/lib/commerce/buyer.ts` reads the switches).
 */
function copyNow(): PeopleCopy {
  const plane = productionComposition.source.latest?.plane ?? controlPlane;
  return plane.copy.people;
}

function fromOf(who: Who): RelayFrom {
  return {
    userId: who.userId,
    market: who.chat.market,
    subjectHash: who.chat.subjectHash,
  };
}

/** Fixed words in their chat, as this call's answer. */
async function said(
  who: Who,
  ctx: Pick<Ctx, "callId">,
  text: string,
  part = ""
) {
  if (text === "") return;
  await sayIn(who.chat, `people-send:${ctx.callId}${part}`, text, {
    turnKey: who.turn.turnKey,
  });
}

/** How they'd name someone in a command, "dhruv", from a label. */
function sayOf(label: string) {
  return label.replace(/^@/u, "").toLowerCase();
}

// Questions ---------------------------------------------------------------------------------------

/** Why a call asked, by its call, so the question can name what code found (one per call). */
const questions = new Map<string, string>();

function keepQuestion(callId: string, text: string) {
  questions.set(callId, text);
  // A turn asks a handful at most; this never grows past a few hundred calls.
  if (questions.size > 500) {
    const [oldest] = questions.keys();
    if (oldest !== undefined) questions.delete(oldest);
  }
}

/** The words a fixed question shows: theirs, in quotes, cut to fit a question. */
function quoted(words: string) {
  const shown = words.length > 300 ? `${words.slice(0, 299)}…` : words;
  return `"${shown}"`;
}

/** A guard's refusal, in the sender's own chat. Never the value. */
function guardLine(copy: PeopleCopy, guard: RelayGuard) {
  if (guard === "code") return copy.refusedCode;
  if (guard === "key") return copy.refusedKey;
  // Words only, so the file's stand in before the first read (control-plane-10).
  const plane = productionComposition.source.latest?.plane ?? controlPlane;
  return cardRefusalText(plane);
}

/** What the sender hears for an outcome, and nothing of the receiver's (plan 3.4). */
function outcomeLine(
  copy: PeopleCopy,
  fill: (text: string, values?: Readonly<Record<string, string>>) => string,
  outcome: RelayOutcome,
  who: string
) {
  switch (outcome) {
    case "sent":
      return fill(copy.sent, { who });
    case "held":
      return fill(copy.heldLater, { who });
    case "may_have_reached":
      return fill(copy.mayHaveReached, { who });
    case "too_many":
      return fill(copy.tooMany, { who });
    case "not_connected":
      return fill(copy.notConnected, { who, ask: who });
    case "not_connected_anymore":
      return fill(copy.notConnectedAnymore, { who });
    case "not_accepted_yet":
      return fill(copy.notAcceptedYet, { who });
    case "card":
    case "code":
    case "key":
      return guardLine(copy, outcome);
    default:
      return fill(copy.couldNotReach, { who });
  }
}

/**
 * Who their words mean, as one of: a person they may message now, a list, or a line to say instead.
 * A link with no live `messages` scope is not a connection: a request still open says so (A9).
 */
async function targetOf(
  who: Who,
  to: string
): Promise<
  | {
      readonly kind: "person";
      readonly target: Extract<Target, { kind: "person" }>;
    }
  | {
      readonly kind: "list";
      readonly target: Extract<Target, { kind: "list" }>;
    }
  | { readonly kind: "say"; readonly text: string }
  | { readonly kind: "ask"; readonly note: string }
> {
  const { copy, fill } = await peopleCopy();
  const target = await resolveTarget(who.userId, to, who.chat.market);
  switch (target.kind) {
    case "person": {
      const scope = await liveScope(db, {
        scope: messagesScope,
        subjectUserId: who.userId,
        viewerUserId: target.otherUserId,
      }).catch(() => undefined);
      return scope
        ? { kind: "person", target }
        : {
            kind: "say",
            text: fill(copy.notConnected, {
              who: target.called,
              ask: target.called,
            }),
          };
    }
    case "list":
      return { kind: "list", target };
    case "waiting":
      return {
        kind: "say",
        text: fill(copy.notAcceptedYet, { who: target.shown }),
      };
    case "ask":
      return {
        kind: "ask",
        note: `More than one goes by that name: ${target.choices.join(", ")}. Ask which one they mean, and send nothing yet.`,
      };
    default:
      return {
        kind: "say",
        text: fill(copy.notConnected, { who: to, ask: to }),
      };
  }
}

// people-say --------------------------------------------------------------------------------------

const saySchema = z.object({
  to: z.string().min(1).max(60).describe(peopleSayWords.parameter("to")),
  words: z
    .string()
    .max(2000)
    .optional()
    .describe(peopleSayWords.parameter("words")),
  gif: z.string().max(60).optional().describe(peopleSayWords.parameter("gif")),
  gifMood: z.enum(reactionMoods).optional(),
  gifEmoji: z.string().max(16).optional(),
  attached: z
    .array(z.string().min(1).max(120))
    .max(5)
    .optional()
    .describe(peopleSayWords.parameter("attached")),
});
type SayInput = z.infer<typeof saySchema>;

/**
 * How a question names a file they sent us, by the name it was kept under, set where the file was
 * found (the approval) and read where the question is built, by the call's own id (SAF12, F5 of
 * the outside review): keyed by the bare name, one person's file description could be shown in
 * another's question on the same process. A call is one person's, as `questions` is keyed.
 */
const keptPhrases = new Map<string, Map<string, string>>();

function keepPhrase(callId: string, name: string, phrase: string) {
  const phrases = keptPhrases.get(callId) ?? new Map<string, string>();
  phrases.set(name, phrase);
  keptPhrases.set(callId, phrases);
  if (keptPhrases.size > 500) {
    const [oldest] = keptPhrases.keys();
    if (oldest !== undefined) keptPhrases.delete(oldest);
  }
}

/** A say's input as its question reads it: with the phrases its own call kept (SAF12). */
type SayAsked = SayInput & {
  readonly phrases?: ReadonlyMap<string, string> | undefined;
};

/** The question for a say that asks: their words shown, and a GIF named with its words. */
function sayQuestion(
  input: Partial<SayInput>,
  phrases: ReadonlyMap<string, string> | undefined
) {
  const copy = copyNow();
  const parts = [
    ...(input.attached ?? []).map(
      (name) => phrases?.get(name.trim().toLowerCase()) ?? quoted(name)
    ),
    ...(input.words?.trim() ? [quoted(input.words.trim())] : []),
    ...(input.gif?.trim()
      ? [`${joinWords(copy).aGif}: ${quoted(input.gif.trim())}`]
      : []),
  ];
  const things =
    parts.length <= 1
      ? (parts[0] ?? "")
      : `${parts.slice(0, -1).join(", ")} ${joinWords(copy).and} ${parts.at(-1) ?? ""}`;
  return copy.askSend
    .replaceAll("{{things}}", things)
    .replaceAll("{{who}}", input.to ?? "");
}

const slottedSay = slotApproval<SayAsked>("people-say", {
  ask: (input, notes) => `${notes} ${sayQuestion(input, input.phrases)}`.trim(),
  // A1 (PXV7): their words, and a GIF's words, each in their own message this turn; anything
  // else asks once, with the words shown, on a clean session too. After the dataflow judge, so a
  // refusal it reaches stays a refusal.
  ownWordsOnly: (input) => [input.words ?? "", input.gif ?? ""],
});

/**
 * People-say's approval (A1, A4): no person's own turn is refused; past that, the slot approval
 * decides, with the session's taint, the dataflow judge, their own words this turn and the step
 * check, in that order.
 */
export const sayApproval = {
  request: async (
    context: Parameters<(typeof slottedSay)["request"]>[0]
  ): Promise<Awaited<ReturnType<(typeof slottedSay)["request"]>>> => {
    const own = ownTurnOf(context.session.auth);
    if (!own) {
      return { type: "denied", reason: copyNow().notFromHere };
    }
    // A code, a card or a key is refused before any question, as people-send's things are (A5,
    // A20): asking "Send ... the code 4821 to dhruv?" would show a send that can never go (PXI19).
    const guard = relayGuardOf(
      `${context.toolInput?.words ?? ""}\n${context.toolInput?.gif ?? ""}`
    );
    if (guard) {
      traceMetric("people.guard", 1, { guard, outcome: "refused" });
      const who = await whose(context);
      if (who) {
        await said(
          who,
          { callId: context.callId },
          guardLine(copyNow(), guard)
        );
      }
      const alreadySaid = await saidNote(who);
      return { type: "denied", reason: alreadySaid };
    }
    // The slot approval first, so the data-flow judge's refusal of whom it goes to stays a
    // refusal with a file attached too (F1, C3V13): it is never turned into a question.
    const decided = await slottedSay.request(context);
    if (decided !== "not-applicable" && decided !== "user-approval") {
      return decided;
    }
    const attached = context.toolInput?.attached ?? [];
    if (attached.length > 0) {
      const things = await attachedApproval(context, attached).catch(
        (cause: unknown) => {
          logFailure("people relay", cause);
          // Nothing could show it is theirs from this message: it asks.
          return "user-approval" as const;
        }
      );
      if (things !== undefined) return things;
    }
    if (decided !== "not-applicable") return decided;
    // Past their words, whom it goes to (DPT2): one they named this turn goes as it would, and one
    // the model chose, or one from someone else's words, asks first with the name shown.
    return (await recipientIsTheirs(context)) ? decided : "user-approval";
  },
  prompt: (input: Parameters<(typeof slottedSay)["prompt"]>[0]) =>
    questions.get(input.callId) ??
    slottedSay.prompt({
      callId: input.callId,
      input: { ...input.input, phrases: keptPhrases.get(input.callId) },
    }),
};

/**
 * Whether people-say's `to` is named in their own message this turn (DPT2), on a clean session as
 * on a tainted one. Nothing to read it against, or a read that fails, is a no: it asks.
 */
async function recipientIsTheirs(context: {
  readonly session: { readonly auth: SessionAuth };
  readonly toolInput?: Partial<SayInput> | undefined;
}) {
  const own = ownTurnOf(context.session.auth);
  const to = context.toolInput?.to ?? "";
  if (!own || to.trim() === "") return false;
  try {
    const bodies = await bodiesOfTurn(db, own.turn.turnKey);
    const ownWords = bodies.map(ownWordsOfBody).join("\n");
    if (!namedInOwnWords(to, ownWords)) return false;
    // Named is not chosen: with another of their people named too ("tell kabir the party for
    // dhruv is at 8"), the model picked one of them, so it asks with the name shown (DY4).
    const others = (await linksOf(db, own.userId))
      .map(({ called }) => called)
      .filter(
        (called) =>
          called.trim() !== "" &&
          !namedInOwnWords(called, to) &&
          !namedInOwnWords(to.replace(/^@/u, ""), called)
      );
    return !others.some((called) => namedInOwnWords(called, ownWords));
  } catch (cause) {
    logFailure("people relay", cause);
    return false;
  }
}

/**
 * Files they sent us in this chat, by the names they were kept under, as people-say may carry them
 * (PXS2): each a kept file of this chat, and whether it came with this turn's own message, which
 * means it was kept at or after the first message of this turn that carried a file, from the chat
 * and not an upload link.
 */
async function attachedOf(who: Who, names: readonly string[]) {
  const [kept, since] = await Promise.all([
    keptHere(who),
    firstAttachedAt(db, who.turn.turnKey),
  ]);
  return names.map((name) => {
    const found = kept.find((each) => each.name === nameKey(name));
    return found === undefined
      ? undefined
      : {
          found: { source: "kept" as const, kept: found },
          thisMessage:
            since !== undefined &&
            found.source === "chat" &&
            found.keptAt >= since,
        };
  });
}

/**
 * People-say with files attached (PXS2): the plain-words rule, no question and the undo, only where
 * every file came with this very message from them, its words passed the card guard (a card seen
 * refuses it with the existing line, in their chat, and nothing goes) and the content screen read
 * them as clean or is off. A file from an earlier message, or words the screen read as instructions
 * or could not read, asks once, naming each thing. Undefined hands on to the slot approval.
 */
async function attachedApproval(
  context: Parameters<(typeof slottedSay)["request"]>[0],
  names: readonly string[]
): Promise<Awaited<ReturnType<(typeof slottedSay)["request"]>> | undefined> {
  const who = await whose(context);
  if (!who) return { type: "denied", reason: copyNow().notFromHere };
  const attached = await attachedOf(who, names);
  const missing = attached.findIndex((each) => each === undefined);
  if (missing >= 0) {
    return {
      type: "denied",
      reason: `No file they sent here is called "${names[missing] ?? ""}". A file made here goes with people-send.`,
    };
  }
  const found = attached.flatMap((each) => (each ? [each.found] : []));
  const copy = copyNow();
  const namer = keptNamer(copy, found);
  for (const each of found) {
    keepPhrase(
      context.callId,
      each.kept.name,
      namer(thingOf(each, who)) ?? quoted(each.kept.name)
    );
  }
  const checked = await checkThings(
    who,
    { things: names, words: context.toolInput?.words },
    found,
    context.toolInput?.to ?? ""
  );
  if (!checked.ok) {
    if (checked.guard) {
      traceMetric("people.guard", 1, {
        guard: checked.guard,
        outcome: "refused",
      });
    }
    if (checked.line !== "") {
      await said(who, { callId: context.callId }, checked.line);
    }
    const alreadySaid = await saidNote(who);
    return {
      type: "denied",
      reason: checked.line === "" ? (checked.note ?? alreadySaid) : alreadySaid,
    };
  }
  const asks = () => {
    if (context.toolInput) {
      keepQuestion(
        context.callId,
        sayQuestion(context.toolInput, keptPhrases.get(context.callId))
      );
    }
    return "user-approval" as const;
  };
  if (attached.some((each) => each?.thisMessage !== true)) return asks();
  if (checked.readText.trim() !== "") {
    // Its wait for the guard ends with its own 15 s, and a read the guard did not answer is read
    // once more inside them (TKC13), so a late guard asks no question of them it need not.
    const { read } = await readThroughScreen(
      productionComposition.stackFor(who.chat.market).contentScreen,
      { text: asUntrustedData(checked.readText), source: "person_message" },
      {
        market: who.chat.market,
        signal: AbortSignal.timeout(15_000),
        correlationHash: who.chat.subjectHash,
      },
      Date.now,
      undefined,
      false,
      false,
      undefined,
      true,
      true
    );
    // Off is as before; clean passes; read as instructions, or not read, asks (fail closed).
    if (read.status !== undefined && read.status !== "clean") {
      traceMetric("people.guard", 1, { guard: "screen", outcome: "flagged" });
      return asks();
    }
  }
  return undefined;
}

/** A GIF made from their words, kept as theirs and shown in their own chat first. */
async function madeGif(who: Who, input: SayInput, ctx: Ctx) {
  const { stack, ctl } = await turnStack(ctx);
  const made = await makeReactionGifFile({
    asked: {
      words: input.gif ?? "",
      emoji: input.gifEmoji,
      mood: input.gifMood,
    },
    market: who.chat.market,
    conversationId: who.chat.conversationId,
    stack,
    ctl: ctl(ctx.abortSignal),
    runKey: `${who.turn.turnKey}:people-say:${ctx.callId}`,
  });
  if (!made.ok || made.kept === undefined) return undefined;
  await sendMadeFile({
    stack,
    ctl: ctl(ctx.abortSignal),
    conversation: who.chat.conversation,
    file: made.file,
    // Its row, so the message it goes as is noted as its copy and a forget of it takes that back
    // (FGT14); with no link of its own beside it, as before.
    kept: { row: made.kept.row, url: "" },
    idempotencyKey: `people-send:${ctx.callId}:gif`,
    toStore: false,
    delivery: made.delivery,
  }).catch((cause: unknown) => {
    logFailure("people relay", cause);
  });
  const thing: RelayThing = {
    source: "made",
    id: made.kept.row.id,
    kind: "gif",
    name: made.file.name,
    made: true,
  };
  return thing;
}

/**
 * The send itself, behind the undo, and what the sender hears. A retried call finds what its first
 * try made and says that again, with no second countdown and nothing sent twice.
 */
async function sendAndSay(input: {
  readonly who: Who;
  readonly ctx: Ctx;
  readonly target:
    | Extract<Awaited<ReturnType<typeof targetOf>>, { kind: "person" }>
    | Extract<Awaited<ReturnType<typeof targetOf>>, { kind: "list" }>;
  readonly words: string;
  readonly things: readonly RelayThing[];
  /** What goes with it, as the guards read it: for the screen and the caution (PXS3). */
  readonly readText?: string | undefined;
  readonly gifAsked: boolean;
}) {
  const { who, ctx, target } = input;
  const { copy, fill } = await peopleCopy();
  const send = relaySendKey(who.turn.turnKey, ctx.callId);
  const label =
    target.kind === "person" ? target.target.called : target.target.name;
  const earlier = await sendAlreadyMade(db, {
    keys:
      target.kind === "person"
        ? [relayKeyOf(send, target.target.otherUserId, false)]
        : [],
    send,
  }).catch(() => undefined);
  if (earlier) {
    await said(
      who,
      ctx,
      outcomeLine(
        copy,
        fill,
        await triedBefore({ ...earlier, messageKey: earlier.key }),
        label
      )
    );
    return { done: true, sent: 1, note: await saidNote(who) };
  }
  const now = Date.now();
  /** What the sender hears for what this send came to. */
  const lineOf = (result: {
    readonly outcome: RelayOutcome;
    readonly reached?: number | undefined;
  }) =>
    target.kind === "list" && result.outcome === "sent"
      ? fill(copy.sentList, {
          list: label,
          count: String(result.reached ?? 1),
        })
      : outcomeLine(copy, fill, result.outcome, label);
  const held = await withUndo({
    auth: ctx.session.auth,
    kind: "message",
    signal: ctx.abortSignal,
    // Where one reply holds, the countdown ends as the outcome itself, "Sent to dhruv.", and is
    // the turn's one message (PX16): never "Sent." and then "Sent to dhruv." under it.
    settledAs: oneReplyIn(who.chat.market)
      ? (result) => (input.gifAsked ? "" : lineOf(result))
      : undefined,
    send: async () =>
      target.kind === "person"
        ? {
            ...(await relayToPerson({
              from: fromOf(who),
              receiverUserId: target.target.otherUserId,
              words: input.words,
              things: input.things,
              readText: input.readText,
              send,
              now,
            })),
            reached: 1,
          }
        : await relayToList({
            from: fromOf(who),
            listId: target.target.listId,
            words: input.words,
            things: input.things,
            readText: input.readText,
            send,
            now,
          }),
  });
  if (!held.sent) {
    traceMetric("people.message", 1, {
      kind: relayKindOf(input.things),
      to: target.kind,
      outcome: "undone",
      reason: "none",
    });
    return { done: false, sent: false, undone: true, note: undoneNote };
  }
  const { result } = held;
  const line = lineOf(result);
  if (held.saidAs === line) {
    // The countdown says it: that message is this turn's answer (PX15, PX16).
    await noteOwnWords(who.turn.turnKey, "people-say", line);
  } else {
    await said(who, ctx, line);
  }
  const gifMade = input.things.some(
    (thing) => thing.made && thing.kind === "gif"
  );
  const gifFailed =
    input.gifAsked &&
    (!gifMade || ("gifFailed" in result && result.gifFailed === true));
  if (gifFailed && result.outcome === "sent") {
    await said(who, ctx, copy.gifNoChannel, ":gif-words");
  }
  // What went is what the ledger says went (tools-7): a held line is on its way, as above; a
  // refusal, a drop or a "not connected" sent nothing.
  return {
    done: result.outcome === "sent",
    sent: result.outcome === "sent" || result.outcome === "held" ? 1 : false,
    note: await saidNote(who),
  };
}

export const peopleSay = registeredTool(
  "tool/people-say",
  {
    availableInSubagents: false,
    inputSchema: saySchema,
    approval: sayApproval,
    async execute(input, context) {
      const who = await whose(context);
      if (!who)
        return { done: false, sent: false, note: copyNow().notFromHere };
      if (!peopleOn(who.chat.market)) {
        return {
          done: false,
          sent: false,
          note: "Messaging people here is not on for them.",
        };
      }
      const { copy } = await peopleCopy();
      const words = relayWords(input.words ?? "", settings.lines.maxChars);
      const gifWords = input.gif?.trim() ?? "";
      const guard = relayGuardOf(`${words}\n${gifWords}`);
      if (guard) {
        traceMetric("people.guard", 1, { guard, outcome: "refused" });
        await said(who, context, guardLine(copy, guard));
        return { done: false, sent: false, note: await saidNote(who) };
      }
      const names = input.attached ?? [];
      if (words === "" && gifWords === "" && names.length === 0) {
        return {
          done: false,
          sent: false,
          note: "There is nothing to send. Ask what to say.",
        };
      }
      const found = await targetOf(who, input.to);
      if (found.kind === "ask")
        return { done: false, sent: false, note: found.note };
      if (found.kind === "say") {
        await said(who, context, found.text);
        return { done: false, sent: false, note: await saidNote(who) };
      }
      // Files they attached (PXS2): checked again as they go, a card refusing them here as before.
      const attached =
        names.length === 0
          ? undefined
          : await (async () => {
              const kept = await attachedOf(who, names);
              if (kept.some((each) => each === undefined)) return undefined;
              return checkThings(
                who,
                { things: names, words },
                kept.flatMap((each) => (each ? [each.found] : [])),
                found.kind === "person"
                  ? found.target.called
                  : found.target.name
              );
            })();
      if (names.length > 0 && attached === undefined) {
        return {
          done: false,
          sent: false,
          note: "No file they sent here goes by that name. A file made here goes with people-send.",
        };
      }
      if (attached && !attached.ok) {
        if (attached.line !== "") await said(who, context, attached.line);
        return { done: false, sent: false, note: await saidNote(who) };
      }
      const files =
        attached?.ok === true
          ? attached.found.map((each) => thingOf(each, who))
          : [];
      const gif =
        gifWords === "" ? undefined : await madeGif(who, input, context);
      if (words === "" && gif === undefined && files.length === 0) {
        await said(
          who,
          context,
          copy.couldNotReach.replaceAll("{{who}}", input.to)
        );
        return { done: false, sent: false, note: await saidNote(who) };
      }
      return sendAndSay({
        who,
        ctx: context,
        target: found,
        words,
        things: [...files, ...(gif === undefined ? [] : [gif])],
        readText: attached?.ok === true ? attached.readText : undefined,
        gifAsked: gifWords !== "",
      });
    },
  },
  placeAsWritten
);

// people-send -------------------------------------------------------------------------------------

const sendSchema = z.object({
  to: z.string().min(1).max(60).describe(peopleSendWords.parameter("to")),
  things: z
    .array(z.string().min(1).max(120))
    .min(1)
    .max(5)
    .describe(peopleSendWords.parameter("things")),
  words: z
    .string()
    .max(2000)
    .optional()
    .describe(peopleSendWords.parameter("words")),
});
type SendInput = z.infer<typeof sendSchema>;

type OwnFile = Awaited<ReturnType<typeof ownMadeFiles>>[number];

/**
 * One named thing of theirs: a file made here (`made`), or a file they sent us in this chat, kept as
 * they sent it (`kept`, PXS1), which is found by the name we kept it under and never by theirs.
 */
type Found =
  | { readonly source: "made"; readonly row: OwnFile }
  | { readonly source: "kept"; readonly kept: KeptOriginal };

/** A name as compared: case, width and spacing aside. */
function nameKey(text: string) {
  return text.normalize("NFKC").trim().toLowerCase();
}

/** Every file they sent us in this chat that is still kept, newest first, or none on a failure. */
async function keptHere(who: Who) {
  const store = productionComposition.stackFor(who.chat.market).blob;
  return listOriginals(who.chat.conversationId, store, {
    market: who.chat.market,
    signal: AbortSignal.timeout(15_000),
    correlationHash: who.chat.subjectHash,
  }).catch((cause: unknown) => {
    logFailure("people relay", cause);
    return [];
  });
}

/**
 * Each named thing among their own files, the newest that matches (plan 1.4): a made file by its
 * name or title, else a file they sent us by the name we kept it under, else a made file whose name
 * holds the words.
 */
async function thingsFor(
  who: Who,
  names: readonly string[]
): Promise<readonly (Found | undefined)[]> {
  const [rows, kept] = await Promise.all([
    ownMadeFiles(db, { userId: who.userId, now: Date.now() }),
    keptHere(who),
  ]);
  return names.map((name): Found | undefined => {
    const wanted = nameKey(name);
    const made = rows.find(
      (row) => nameKey(row.name) === wanted || nameKey(row.title) === wanted
    );
    if (made) return { source: "made", row: made };
    const original = kept.find((each) => each.name === wanted);
    if (original) return { source: "kept", kept: original };
    const near = rows.find(
      (row) =>
        nameKey(row.name).includes(wanted) ||
        nameKey(row.title).includes(wanted)
    );
    return near ? { source: "made", row: near } : undefined;
  });
}

function thingOf(found: Found, who: Who): RelayThing {
  if (found.source === "kept") {
    return {
      source: "kept",
      id: found.kept.name,
      kind: thingKindOf(found.kept.mediaType, found.kept.name),
      name: found.kept.name,
      // Theirs, as they sent it: no AI label on its caption.
      made: false,
      conversationId: who.chat.conversationId,
    };
  }
  return {
    source: "made",
    id: found.row.id,
    kind: thingKindOf(found.row.mediaType, found.row.name),
    name: found.row.name,
    // Made here, by the AI (a document, a drawn picture, a GIF): its caption carries the label.
    made: true,
  };
}

function bytesOfFound(found: Found) {
  return found.source === "kept" ? found.kept.bytes : found.row.bytes;
}

/** How a question names a file they sent us: what it is and its size, never a name of ours. */
function keptNamer(copy: PeopleCopy, found: readonly Found[]) {
  return (thing: RelayThing) => {
    const kept = found.find(
      (each) => each.source === "kept" && each.kept.name === thing.id
    );
    if (kept?.source !== "kept") return undefined;
    return copy.thingKept
      .replaceAll("{{kind}}", originalKindWords(kept.kept.kind))
      .replaceAll("{{size}}", sizeWords(kept.kept.bytes));
  };
}

/** What a read of a file's words came to: its words, and whether they were read only in part. */
interface FileRead {
  readonly text: string;
  readonly partial: boolean;
}

/** Office files read as a zip: what a kept file's words can be read from (PXS1). */
const zipped = /officedocument|opendocument/u;

function plainText(mediaType: string) {
  return (
    mediaType.startsWith("text/") ||
    mediaType === "application/json" ||
    mediaType === "application/x-ndjson" ||
    mediaType === "application/xml" ||
    mediaType === "application/yaml"
  );
}

/**
 * A file's own words, for the guards before it is shown for a yes or goes (A20, PXS1), and whether
 * nothing could read all of them (F3Y4): a PDF or an office file read past its limit, or a file
 * they sent us that nothing here reads at all (an archive, an old Office file, anything else), is
 * read only in part. A picture, a recording and a video they sent us were read for a card as they
 * came in, and one with a card seen in it was never kept (FCG2, FCG3, MY1), so here they have no
 * words to read.
 */
async function readOf(found: Found, who: Who): Promise<FileRead> {
  const signal = AbortSignal.timeout(15_000);
  let bytes: Uint8Array | undefined;
  let market: string;
  let mediaType: string;
  if (found.source === "kept") {
    const { kind } = found.kept;
    mediaType = found.kept.mediaType.toLowerCase();
    if (kind === "image" || kind === "audio" || kind === "video") {
      return { text: "", partial: false };
    }
    if (kind !== "pdf" && !plainText(mediaType) && !zipped.test(mediaType)) {
      return { text: "", partial: true };
    }
    // Kept under the chat they sent it in, in that chat's market store.
    market = who.chat.market;
    bytes = new Uint8Array(
      await readOriginal(
        found.kept,
        productionComposition.stackFor(market).blob,
        { market, signal, correlationHash: who.chat.subjectHash }
      )
    );
  } else {
    market = found.row.market;
    mediaType = found.row.mediaType.toLowerCase();
    bytes = await productionComposition
      .stackFor(market)
      .blob.get(found.row.blobKey, {
        market,
        signal,
        correlationHash: who.chat.subjectHash,
      });
    if (bytes === undefined) return { text: "", partial: true };
  }
  const stack = productionComposition.stackFor(market);
  // Read as theirs, so the market's status sees whose it is (PXI20).
  const ctl = { market, signal, correlationHash: who.chat.subjectHash };
  if (mediaType === "application/pdf") {
    const checked = await stack.media.checkPdf(
      { bytes, maxMs: 5000, maxTextChars: 50_000 },
      ctl
    );
    return { text: checked.text, partial: checked.truncated };
  }
  if (plainText(mediaType)) {
    return { text: new TextDecoder().decode(bytes), partial: false };
  }
  if (zipped.test(mediaType)) {
    const extracted = await stack.media.extractText(
      {
        bytes,
        format: "zip",
        maxChars: 50_000,
        maxInflatedBytes: 20_000_000,
        maxMs: 5000,
      },
      ctl
    );
    return { text: extracted.text, partial: extracted.truncated };
  }
  // A made picture, recording or file of ours with no words to read: ours, made here.
  return { text: "", partial: false };
}

/** What stops a send before it is asked, the fixed line to say for it, or what it may go with. */
type Checked =
  | {
      readonly ok: false;
      readonly line: string;
      readonly note?: string | undefined;
      readonly guard?: RelayGuard | undefined;
    }
  | {
      readonly ok: true;
      readonly found: readonly Found[];
      readonly readText: string;
    };

/**
 * What stops a send before it is asked (A12, A20, A3, F3Y4, PXS1): a thing that is not theirs or is
 * gone, a copy someone sent them, one over the size every app takes, a file with a card, a code or
 * a key in its words, one whose words nothing could read all of, and the same guards on the words.
 * Otherwise the things and their words, read once, for the screen and the caution as they go.
 */
async function checkThings(
  who: Who,
  input: {
    readonly things: readonly string[];
    readonly words?: string | undefined;
  },
  found: readonly (Found | undefined)[],
  label: string
): Promise<Checked> {
  const { copy, fill } = await peopleCopy();
  const missing = found.findIndex((each) => each === undefined);
  if (missing >= 0) {
    return {
      ok: false,
      line: "",
      note: `No file of theirs here is called "${input.things[missing] ?? ""}". Ask which one they mean, or make it first.`,
    };
  }
  const all = found.filter((each): each is Found => each !== undefined);
  if (
    all.some(
      (each) => each.source === "made" && each.row.receivedFromUserId !== null
    )
  ) {
    return { ok: false, line: fill(copy.noPassingOn, { who: label }) };
  }
  if (
    all.some((each) => overFileLimit(bytesOfFound(each), settings.files.maxMb))
  ) {
    return {
      ok: false,
      line: fill(copy.tooBig, { mb: String(settings.files.maxMb) }),
    };
  }
  const wordsGuard = relayGuardOf(input.words ?? "");
  if (wordsGuard) {
    return { ok: false, line: guardLine(copy, wordsGuard), guard: wordsGuard };
  }
  const texts: string[] = [];
  for (const each of all) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A handful of files, each read once.
    const read = await readOf(each, who).catch((cause: unknown) => {
      logFailure("people relay", cause);
      return undefined;
    });
    // A file nothing could read, or read all of, is not shown for a yes: nobody checked it.
    if (read === undefined || read.partial) {
      return { ok: false, line: copy.refusedUnread };
    }
    const guard = relayGuardOf(read.text);
    if (guard) return { ok: false, line: guardLine(copy, guard), guard };
    if (read.text.trim() !== "") texts.push(read.text);
  }
  return { ok: true, found: all, readText: texts.join("\n\n") };
}

/** The question: each thing named, the receiver named, and a new connection's handle (A17). */
async function sendQuestion(
  who: Who,
  input: SendInput,
  found: readonly Found[],
  target: Awaited<ReturnType<typeof targetOf>>
) {
  const copy = copyNow();
  const things = thingsNamed(
    found.map((each) => thingOf(each, who)),
    joinWords(copy),
    keptNamer(copy, found)
  );
  const withWords = input.words?.trim()
    ? `${things} ${joinWords(copy).and} ${quoted(input.words.trim())}`
    : things;
  if (target.kind === "list") {
    return copy.askSendList
      .replaceAll("{{who}}", target.target.name)
      .replaceAll("{{things}}", withWords);
  }
  if (target.kind !== "person") {
    return copy.askSend
      .replaceAll("{{who}}", input.to)
      .replaceAll("{{things}}", withWords);
  }
  const link = (await linksOf(db, who.userId)).find(
    (each) => each.link.id === target.target.linkId
  );
  const fresh =
    link !== undefined && Date.now() - link.link.createdAt.getTime() < dayMs;
  const name = fresh
    ? await atNameOf(db, target.target.otherUserId)
    : undefined;
  if (fresh && name) {
    return copy.askSendNew
      .replaceAll("{{who}}", target.target.called)
      .replaceAll(
        "{{handle}}",
        shownAtName(name.name, who.chat.conversation.channel)
      )
      .replaceAll("{{things}}", withWords);
  }
  return copy.askSend
    .replaceAll("{{who}}", target.target.called)
    .replaceAll("{{things}}", withWords);
}

/**
 * People-send's approval: always asks (it is irreversible), with a question built in code that names
 * each thing and the receiver. What would refuse it anyway refuses before the question, in fixed
 * words in their chat. Outside a person's own turn, nothing (A4).
 */
export const sendApproval = {
  request: async (context: {
    readonly session: { readonly auth: SessionAuth };
    readonly toolInput?: Partial<SendInput> | undefined;
    readonly callId: string;
  }) => {
    const own = ownTurnOf(context.session.auth);
    if (!own) return { type: "denied" as const, reason: copyNow().notFromHere };
    const input = context.toolInput;
    if (
      input?.to === undefined ||
      input.things === undefined ||
      input.things.length === 0
    ) {
      return "user-approval" as const;
    }
    const full: SendInput = {
      to: input.to,
      things: input.things,
      words: input.words,
    };
    try {
      const who = await whose(context);
      if (!who)
        return { type: "denied" as const, reason: copyNow().notFromHere };
      const target = await targetOf(who, full.to);
      if (target.kind === "say") {
        await said(who, { callId: context.callId }, target.text);
        const alreadySaid = await saidNote(who);
        return { type: "denied" as const, reason: alreadySaid };
      }
      if (target.kind === "ask")
        return { type: "denied" as const, reason: target.note };
      const label =
        target.kind === "person" ? target.target.called : target.target.name;
      const found = await thingsFor(who, full.things);
      const checked = await checkThings(who, full, found, label);
      if (!checked.ok) {
        if (checked.guard) {
          traceMetric("people.guard", 1, {
            guard: checked.guard,
            outcome: "refused",
          });
        }
        if (checked.line !== "")
          await said(who, { callId: context.callId }, checked.line);
        const alreadySaid = await saidNote(who);
        return {
          type: "denied" as const,
          reason:
            checked.line === "" ? (checked.note ?? alreadySaid) : alreadySaid,
        };
      }
      keepQuestion(
        context.callId,
        await sendQuestion(who, full, checked.found, target)
      );
    } catch (cause) {
      logFailure("people relay", cause);
    }
    return "user-approval" as const;
  },
  prompt: ({
    callId,
    input,
  }: {
    readonly callId: string;
    readonly input: SendInput;
  }) =>
    questions.get(callId) ??
    copyNow()
      .askSend.replaceAll("{{who}}", input.to)
      .replaceAll(
        "{{things}}",
        input.things.map(quoted).join(` ${joinWords(copyNow()).and} `)
      ),
};

export const peopleSend = registeredTool(
  "tool/people-send",
  {
    availableInSubagents: false,
    inputSchema: sendSchema,
    approval: sendApproval,
    async execute(input, context) {
      const who = await whose(context);
      if (!who)
        return { done: false, sent: false, note: copyNow().notFromHere };
      if (!peopleOn(who.chat.market)) {
        return {
          done: false,
          sent: false,
          note: "Messaging people here is not on for them.",
        };
      }
      const found = await targetOf(who, input.to);
      if (found.kind === "ask")
        return { done: false, sent: false, note: found.note };
      if (found.kind === "say") {
        await said(who, context, found.text);
        return { done: false, sent: false, note: await saidNote(who) };
      }
      const label =
        found.kind === "person" ? found.target.called : found.target.name;
      const checked = await checkThings(
        who,
        input,
        await thingsFor(who, input.things),
        label
      );
      if (!checked.ok) {
        if (checked.line !== "") await said(who, context, checked.line);
        return {
          done: false,
          sent: false,
          note:
            checked.line === ""
              ? (checked.note ?? (await saidNote(who)))
              : await saidNote(who),
        };
      }
      const things = checked.found
        .map((each) => thingOf(each, who))
        .slice(0, settings.lines.thingsPerSend);
      return sendAndSay({
        who,
        ctx: context,
        target: found,
        words: relayWords(input.words ?? "", settings.lines.maxChars),
        things,
        readText: checked.readText,
        gifAsked: false,
      });
    },
  },
  placeAsWritten
);

// people-forget -----------------------------------------------------------------------------------

const forgetSchema = z.object({
  person: z
    .string()
    .min(1)
    .max(60)
    .describe(peopleForgetWords.parameter("person")),
  what: z
    .enum(["sent", "received"])
    .describe(peopleForgetWords.parameter("what")),
  since: z
    .string()
    .max(40)
    .optional()
    .describe(peopleForgetWords.parameter("since")),
});

/** The person their words mean among those they've sent to or heard from, connected or not now. */
async function personOf(who: Who, words: string, what: "sent" | "received") {
  const target = await resolveTarget(who.userId, words, who.chat.market);
  if (target.kind === "person")
    return { userId: target.otherUserId, label: target.called };
  // Gone from their connections since: found among the people they relayed with, by label.
  const rows =
    what === "sent" ? await relaysFrom(db, { senderUserId: who.userId }) : [];
  const wanted = sayOf(words.trim());
  const others = [...new Set(rows.map((row) => row.receiverUserId))];
  for (const userId of others) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A handful of people.
    const label = await labelOf(who.userId, userId);
    if (sayOf(label) === wanted) return { userId, label };
  }
  return undefined;
}

/** The time a forget's question names, where one was given (SAF3): as the call wrote it. */
function sinceAsked(since: string | undefined) {
  return since === undefined || since.trim() === ""
    ? ""
    : ` since ${since.trim()}`;
}

/**
 * A forget's time, read only as the ISO date its parameter asks for (SAF3): a plain `Date` reads
 * "Dec 3", "12/3" or "3" as a day in 2001, which would take all of it while the question said
 * "since Dec 3". Anything else is an invalid time, which is asked about.
 */
function sinceOf(given: string) {
  const trimmed = given.trim();
  return /^\d{4}-\d{2}-\d{2}(?:$|[T ])/u.test(trimmed)
    ? new Date(trimmed)
    : new Date(Number.NaN);
}

export const peopleForget = registeredTool("tool/people-forget", {
  availableInSubagents: false,
  inputSchema: forgetSchema,
  approval: slotApproval<z.infer<typeof forgetSchema>>("people-forget", {
    ask: (input, notes) =>
      `${notes} ${input.what === "sent" ? `Take back what you sent ${input.person}${sinceAsked(input.since)}?` : `Forget what ${input.person} sent you${sinceAsked(input.since)}?`}`.trim(),
  }),
  async execute(input, context) {
    const who = await whose(context);
    if (!who) return { done: false, note: copyNow().notFromHere };
    // A time they gave that does not read is asked about, never taken as all of it (SAF3, G4).
    const since = input.since === undefined ? undefined : sinceOf(input.since);
    if (since !== undefined && Number.isNaN(since.getTime())) {
      return {
        done: false,
        note: `"${input.since ?? ""}" does not read as a date, so nothing was forgotten. Ask them from which day they mean, or whether they mean all of it.`,
      };
    }
    const { copy, fill } = await peopleCopy();
    const other = await personOf(who, input.person, input.what);
    if (!other) {
      return {
        done: false,
        note: `Nobody they've messaged here is called ${input.person}. Ask who they mean.`,
      };
    }
    if (input.what === "received") {
      const gone = await forgetReceivedFrom({
        receiverUserId: who.userId,
        senderUserId: other.userId,
        since,
      });
      traceMetric("people.forget", 1, { scope: "one", outcome: "done" });
      auditLater({
        type: "circle.sent_forgotten",
        actor: { kind: "user" },
        subject: who.chat.subjectHash,
        market: who.chat.market,
        reasonCode: "received",
        itemCount: gone.taken,
      });
      // The fixed line says all of it went, so with a time only the count and the day are handed
      // on, and the reply says them (SAF3): what came before stays.
      if (since !== undefined) {
        return {
          done: true,
          forgotten: gone.taken,
          since: since.toISOString(),
          note: `Tell them in one line how many messages from ${other.label} since that day are gone from here (forgotten), and that what came before stays.`,
        };
      }
      await said(who, context, fill(copy.forgotReceived, { who: other.label }));
      return { done: true, forgotten: gone.taken, note: await saidNote(who) };
    }
    const done = await forgetSentTo({
      senderUserId: who.userId,
      receiverUserId: other.userId,
      since,
    });
    const line =
      done.kept > 0
        ? fill(copy.forgotSentPartly, {
            count: String(done.taken - done.kept),
            who: other.label,
            kept: String(done.kept),
            app: appNameOf(done.keptOn ?? ""),
          })
        : fill(copy.forgotSent, {
            count: String(done.taken),
            who: other.label,
          });
    traceMetric("people.forget", 1, {
      scope: "one",
      outcome: done.kept > 0 ? "partly" : "done",
    });
    // Codes and a count, never who it was to (A18).
    auditLater({
      type: "circle.sent_forgotten",
      actor: { kind: "user" },
      subject: who.chat.subjectHash,
      market: who.chat.market,
      reasonCode: done.kept > 0 ? "sent.partly" : "sent",
      itemCount: done.taken,
    });
    await said(who, context, line);
    return { done: true, note: await saidNote(who) };
  },
});

/**
 * Offered where their market has people messaging on (`withSwitchOn`, every row carries the
 * switch). Where it is off, nothing is resolved, forgetting included: nothing travels there, and
 * "forget everything" still takes back what they sent (`people_sent` in the memory forget; PXI3).
 * Each call still runs only in their own turn (A4).
 */
export default defineDynamic((context) => {
  const found = buyerOf(context.session.auth);
  const tools = {
    "people-say": peopleSay,
    "people-send": peopleSend,
    "people-forget": peopleForget,
  };
  return resolveModeTools(context, {
    interactive:
      found === undefined ? tools : withSwitchOn(found.turn.market, tools),
  });
});
