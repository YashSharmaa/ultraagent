/**
 * A fact about someone's health needs their say before it goes into memory, and a sign someone
 * is using this for work on patients opens a case with a clock for an operator. Neither keeps
 * what was said: a consent row holds a scope and a template, and a case holds a closed code.
 * See docs/architecture.md sections 13 and 14. Readings for counsel, not legal advice.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { createHash } from "node:crypto";
import type { ApprovalPolicy } from "eve/tools/approval";
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { caseClockDays } from "@core/compliance/blocks";
import type { ChannelId } from "@core/control-plane/types";
import { fillName } from "@core/turn/entry";
import {
  healthVerdictOf,
  healthWordsIn,
  readProfessionalSignal,
  readsAsHealthFact,
} from "@core/safety/health";
import type { HealthReadCode, ProfessionalSignal } from "@core/safety/health";
import type { ConversationRef } from "@core/ports/channel";
import { chanceOfYes } from "@core/turn/chance";
import {
  combinedThresholds,
  healthNoteCacheKey,
  healthNoteQuestions,
  quick,
  quickThresholds,
} from "@core/turn/questions";
import { healthRead } from "@core/turn/triage";
import { asUntrustedData } from "@core/safety/untrusted";
import { db } from "@db";
import { bodiesOfTurn } from "@db/services/messaging";
import { openComplianceCase } from "@db/services/cases";
import { countMemoryDay } from "@db/services/eq-counts";
import { hasHealthConsent } from "@db/services/proactive";
import { publicWebOrigin } from "@shared/environment/origin";
import { noteConsent } from "../rights/desk";
import { turnAttributes } from "./attributes";
import type { TurnAttributes } from "./attributes";
import { sendOwed } from "./delivery";
import {
  memoryAsking,
  memoryGate,
  shownAround,
  shownOfSave,
  unaskedSaveDropped,
} from "./taint";
import { auditLater, currentTrace, logFailure } from "./trace";

type SessionAuth = SessionContext["session"]["auth"];

const dayMs = 24 * 60 * 60 * 1000;

/** The health policy's page, where a phone can open it (LK1). */
function healthPolicyUrl() {
  const origin = publicWebOrigin();
  return origin === undefined
    ? undefined
    : `${origin}${controlPlane.pages.healthPolicy}`;
}

/** Which words someone agreed to, so that can be shown later. Not the words. */
function templateOf(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** How long a line waits on its own reading. Past it the line reads as health, so they are asked. */
const healthNoteMs = 1500;

/**
 * The health question about one line to keep (MEM-HEALTH-TYPED, decision TQ3): a save on a turn
 * whose message read yes or was not read in time (OA-1), an edit in the Mini App, and the look back. The line is the evidence and the question is the same for every line. It reads
 * at the line of whoever answered (`quickThresholds` for Jev, `combinedThresholds` for Decisions),
 * and a failure, a refusal or a late answer is undefined, which every caller reads as health.
 * A person's words reach Jev by the market's chain for the message family, wherever policy lets
 * them: at `internal` on the open-retention exception, and above it only once a zero-retention
 * agreement is recorded on its declaration.
 */
async function healthOfNote(input: {
  readonly market: string;
  readonly note: string;
  readonly channel?: ChannelId | undefined;
  readonly subjectHash?: string | undefined;
}): Promise<"yes" | "no" | undefined> {
  // The line's time starts before the registry is read, as it did before the words moved there.
  const signal = AbortSignal.timeout(healthNoteMs);
  try {
    // The words are the current view of the registry: one this process cannot read fails as the
    // call does, and the line reads as health, so they are asked (fail closed).
    const prompts = await turnPrompts({ market: input.market });
    const { combined, oneJudgment } = healthNoteQuestions(prompts);
    const trace = currentTrace();
    const result = await productionComposition
      .stackFor(input.market)
      .llm.decide(
        {
          route: "triage",
          family: "message",
          channel: input.channel,
          input: [
            { role: "user", content: [{ type: "text", text: input.note }] },
          ],
          questions: combined,
          oneJudgment,
          promptCacheKey: healthNoteCacheKey(prompts),
        },
        {
          market: input.market,
          signal,
          correlationHash: input.subjectHash,
          trace: trace ? { ...trace, artifactSet: prompts.set } : undefined,
        }
      );
    return healthRead(
      chanceOfYes(result.answers.find(({ id }) => id === quick.healthFact)),
      result.asked === "one_judgment"
        ? quickThresholds.healthFrom
        : combinedThresholds.healthFrom
    );
  } catch (cause) {
    logFailure("health note", cause);
    return undefined;
  }
}

const healthCarriedId = "health_carried";
/** Stable per question set, never per person. */
const healthCarriedCacheKey = "health-carried-v1";
const healthCarriedArtifact = "question/health.carried";

/**
 * Whether a line to keep carries, in other words, a health fact their message states (OX13): asked
 * only where the message read yes and the line alone read no. A line about someone else's chosen
 * diet or a money rule is no, as ruling E5 reads it. The message is every word the turn brought,
 * their voice note and what they forwarded too, since triage read the same (OG3). No message to
 * read, a failed read of it, and a failed or late reading are undefined, which asks.
 */
async function healthCarried(
  turn: TurnAttributes,
  saved: string
): Promise<"yes" | "no" | undefined> {
  const bodies = await bodiesOfTurn(db, turn.turnKey).catch(
    (cause: unknown) => {
      logFailure("health note", cause);
      return undefined;
    }
  );
  const said = (bodies ?? []).join("\n").trim();
  if (said === "") return undefined;
  try {
    // A registry this process cannot read is a reading that failed, which asks.
    const prompts = await turnPrompts(turn);
    const questions = [
      asDecideQuestion(prompts.question(healthCarriedArtifact)),
    ];
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify({
                    message: said.slice(0, 2000),
                    line: saved.slice(0, 500),
                  })
                ),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf(healthCarriedCacheKey, [
          healthCarriedArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(healthNoteMs),
        correlationHash: turn.subjectHash,
        trace: currentTrace(),
      }
    );
    const chance = chanceOfYes(
      result.answers.find(({ id }) => id === healthCarriedId)
    );
    if (chance === undefined) return undefined;
    return chance >= quickThresholds.healthFrom ? "yes" : "no";
  } catch (cause) {
    logFailure("health note", cause);
    return undefined;
  }
}

/** A line read off the chat path: the list, then the line's own typed reading. */
export async function readsAsHealthNote(input: {
  readonly market: string;
  readonly note: string;
  readonly channel?: ChannelId | undefined;
  readonly subjectHash?: string | undefined;
}) {
  if (input.note.trim() === "") return false;
  if (readsAsHealthFact(input.note)) return true;
  return healthVerdictOf(false, await healthOfNote(input)).health;
}

/** What each save on a turn was read as, so the gate, its question and its yes agree in one process. */
const readSaves = new Map<string, HealthOfSave>();
const readSavesLimit = 500;

interface HealthOfSave {
  readonly health: boolean;
  /** How it read, for the day count. None where only the list read it, as before the question. */
  readonly code?: HealthReadCode | undefined;
}

function saveKey(turn: TurnAttributes, saved: string) {
  return `${turn.turnKey}:${createHash("sha256").update(saved).digest("hex").slice(0, 16)}`;
}

/**
 * Whether a line about to be kept on this turn is a health fact: the one verdict the consent gate,
 * the question it asks, the yes it notes and the consent count read (MEM-HEALTH-TYPED, TQ3). A
 * message that read no costs no wait: nothing in it is health. Where it read yes, or nobody read it
 * in time, each line is read on its own (OA-1, ruling E5), so one allergy in a message no longer
 * makes a partner's diet or a money rule ask. A line read that fails or is late falls back to the
 * message's own yes, as before, and asks; on a message nobody read, no answer asks too. A turn
 * whose path reads no message of theirs has the list alone. Taking a line out is never health.
 */
export async function healthOfSave(
  turn: TurnAttributes,
  saved: string
): Promise<HealthOfSave | undefined> {
  if (saved.trim() === "") return undefined;
  const list = readsAsHealthFact(saved);
  if (turn.health === undefined) return { health: list };
  const key = saveKey(turn, saved);
  const known = readSaves.get(key);
  if (known) return known;
  // The list decides alone where it reads the line; a message that read no next; and otherwise the
  // line's own reading, with the message's yes behind it where that reading does not come.
  const typed = list
    ? undefined
    : turn.health === "no"
      ? "no"
      : ((await healthOfNote({
          market: turn.market,
          note: saved,
          channel: turn.channel,
          subjectHash: turn.subjectHash,
        })) ?? (turn.health === "yes" ? "yes" : undefined));
  // A message that read yes and a line that reads no alone: the line may be its health fact in other
  // words ("No shellfish in restaurant picks" for "I'm allergic to shellfish"), so whether it
  // carries one the message states is read too, and a reading that does not come asks (OX13).
  const carried =
    typed === "no" && turn.health === "yes"
      ? await healthCarried(turn, saved)
      : "no";
  const read = healthVerdictOf(list, carried === "no" ? typed : "yes");
  readSaves.set(key, read);
  const oldest = readSaves.keys().next().value;
  if (readSaves.size > readSavesLimit && oldest !== undefined) {
    readSaves.delete(oldest);
  }
  return read;
}

/**
 * Whether a line kept on this turn read as health, positively: the list, or a typed yes on the
 * message or the line, never a reading that was late or failed (TQ3). It is what a standing consent
 * and a line's `[health]` tag rest on (TM5), from the same verdict the gate read, so no second call.
 * The list alone, on a path that reads no message, is a positive reading as it always was.
 */
export async function healthReadOnTurn(turn: TurnAttributes, saved: string) {
  const read = await healthOfSave(turn, saved);
  return read?.code === undefined
    ? read?.health === true
    : read.code === "list_yes" || read.code === "question_yes";
}

/**
 * The calls the gate asked about as a health fact, for the words of their question: whether
 * anything read the line, or it asks only because nothing did in time (EQ-7, decision KB3).
 */
const healthAsks = new Map<string, "read" | "unchecked">();

/**
 * Saving something for later. A health fact asks first, unless they have already said yes and
 * have not taken it back, tainted or not; what reads as one is `healthOfSave`'s. Each save the gate
 * reads is counted by how it read (`memory.health`, a day count: a code, never the words). Anything
 * else goes by what `memoryGate` says.
 */
export function memoryConsentGate<TInput>(
  written: (input: TInput) => string
): ApprovalPolicy<TInput> {
  const tainted = memoryGate(written);
  return async (context) => {
    const { session, toolInput, callId } = context;
    const turn = turnAttributes(session.auth);
    if (turn && toolInput !== undefined) {
      const read = await healthOfSave(turn, written(toolInput));
      if (read?.code !== undefined) countHealthRead(turn, read.code);
      if (read?.health) {
        const consented = await hasHealthConsent(db, turn.subjectHash).catch(
          () => false
        );
        if (!consented) {
          // A planted line they never asked to keep is dropped, not put to them (OA-1, E5).
          const dropped = await unaskedSaveDropped(
            session.auth,
            written(toolInput)
          );
          if (dropped) return dropped;
          noteHealthAsk(callId, read.code === "timeout" ? "unchecked" : "read");
          return "user-approval";
        }
      }
    }
    return tainted(context);
  };
}

function noteHealthAsk(callId: string | undefined, how: "read" | "unchecked") {
  if (callId === undefined) return;
  healthAsks.set(callId, how);
  const oldest = healthAsks.keys().next().value;
  if (healthAsks.size > readSavesLimit && oldest !== undefined) {
    healthAsks.delete(oldest);
  }
}

/** A count never fails what it counts. */
function countHealthRead(turn: TurnAttributes, code: HealthReadCode) {
  void countMemoryDay(db, {
    name: "memory.health",
    code,
    market: turn.market,
    at: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("memory count", cause);
  });
}

/**
 * What they are asked. A health fact says why it is asking, and where to read more. `display` is
 * what its tool shows a person of it (SXS2-C2-9), where that is not the judged words themselves.
 */
export function memoryConsentAsking<TInput>(
  written: (input: TInput) => string,
  display?: (input: TInput) => string
) {
  const otherwise = memoryAsking(written, display);
  return (asked: { readonly callId: string; readonly input: TInput }) => {
    const saved = written(asked.input);
    const how = healthAsks.get(asked.callId);
    healthAsks.delete(asked.callId);
    // The list reads it here and now, which is a reading; only a late one with no list match is
    // asked about as unchecked, in words that claim no reading (KB3).
    const listed = readsAsHealthFact(saved);
    if (!listed && how === undefined) return otherwise(asked);
    return healthPrompt(
      saved,
      display?.(asked.input),
      !listed && how === "unchecked"
    );
  };
}

/**
 * How much a health question may quote where nothing places the health fact in the words (a typed
 * reading found it, or nothing read it in time): more than a question shows around a placed one,
 * so a consent is not given on a quote cut before what it is about (SXS2-C2-9's cold check).
 */
const unplacedChars = 600;

/**
 * The health question, quoting the health fact it asks consent for (SXS2-C2-9's cold check): the
 * words around the first the list reads as one, in the tool's display where that holds them and in
 * the judged words where it does not (a work's display once left out its notes, so the question
 * asked about diabetes and quoted none of it); where nothing places it, as much as fits.
 */
function healthPrompt(
  saved: string,
  display: string | undefined,
  unchecked = false
) {
  const about = healthWordsIn(display ?? saved) ?? healthWordsIn(saved);
  const shown =
    about === undefined
      ? shownAround(display ?? saved, undefined, unplacedChars)
      : shownOfSave(saved, display, about);
  const { copy } = controlPlane;
  const asked = fillName(
    controlPlane,
    unchecked ? copy.health.memoryPromptUnchecked : copy.health.memoryPrompt
  ).replaceAll("{{saved}}", shown);
  const url = healthPolicyUrl();
  return url
    ? `${asked} ${copy.health.policyLink.replaceAll("{{url}}", url)}`
    : asked;
}

/**
 * They said yes, and this is running. It stands until they take it back, so they are asked
 * about the first fact and not about every one. Awaited, because it is what says they agreed.
 * A line asked about only because nothing read it in time keeps its own yes and stands for no
 * other: a standing consent needs a line something read as health (TQ3).
 */
export async function noteHealthConsent(auth: SessionAuth, saved: string) {
  const turn = turnAttributes(auth);
  if (!turn) return;
  if (!(await healthReadOnTurn(turn, saved))) return;
  if (await hasHealthConsent(db, turn.subjectHash).catch(() => false)) return;
  await noteConsent({
    subject: turn.subjectHash,
    channel: turn.channel,
    market: turn.market,
    scope: "health_facts",
    action: "given",
    source: "approval",
    template: templateOf(controlPlane.copy.health.memoryPrompt),
  });
}

/**
 * A sign of work on patients. The case is what matters, and opening it is one atomic write, so
 * they are told once, however many messages say the same, and the turn goes on either way.
 */
export async function noteProfessionalSignal(input: {
  readonly words: string;
  readonly subject: string;
  readonly market: string;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly turnKey: string;
  /** Already read elsewhere, such as from a mailbox they connected. Then `words` is not read. */
  readonly signal?: ProfessionalSignal | undefined;
}) {
  const signal = input.signal ?? readProfessionalSignal(input.words);
  if (!signal) return;
  const { plane } = await productionComposition.source.effective();
  const channel = input.conversation.channel;
  const opened = await openComplianceCase(db, {
    signal,
    subjectHash: input.subject,
    market: input.market,
    channel,
    dueAt: new Date(Date.now() + caseClockDays * dayMs),
  }).catch((cause: unknown) => {
    logFailure("case open", cause);
    return undefined;
  });
  if (!opened) return;
  auditLater({
    type: "case.opened",
    actor: { kind: "system" },
    subject: input.subject,
    market: input.market,
    channel,
    reasonCode: signal,
  });
  const text = fillName(plane, plane.copy.health.clinicianNotice);
  await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
    key: `${input.turnKey}:case`,
    body: text,
    bubbles: [text],
  });
}
