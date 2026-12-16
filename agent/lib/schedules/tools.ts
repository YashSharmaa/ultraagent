import type { ToolContext } from "eve/tools";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "@core/ports/llm";
import { settledAt } from "@core/turn/chance";
import { quickThresholds } from "@core/turn/questions";
import { z } from "zod";
import {
  scheduledJobReach,
  type createScheduledAgentJob,
  type listScheduledAgentJobs,
} from "@db/services/scheduled-agent-jobs";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { outboundByKey } from "@db/services/living";
import { asUntrustedData } from "@core/safety/untrusted";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { scheduleConversationChannels } from "@db/schema/schedules";
import type { SavedReach } from "@core/safety/saved-text";
import type { ScheduleTiming } from "@shared/schedules/timing";
import {
  readWhen,
  whenShown,
  whenShownIn,
  zoneShown,
} from "@core/safety/when-said";

const conversationChannelSchema = z.enum(scheduleConversationChannels);

/**
 * Who a schedule belongs to and where its messages go back to. On a messaging channel that is
 * our own conversation row, which outlives any session. On the framework's channel, which only an
 * evaluation uses, it is the session.
 */
export function scheduleOwner(context: {
  readonly session: Pick<ToolContext["session"], "id" | "auth">;
}) {
  const auth = context.session.auth.current;
  if (auth?.principalType !== "user") {
    throw new Error("An authenticated user is required to manage schedules.");
  }
  const turn = turnAttributes(context.session.auth);
  return {
    conversation: turn
      ? {
          conversationChannel: conversationChannelSchema.parse(turn.channel),
          conversationId: turn.conversationId,
        }
      : {
          conversationChannel: z
            .literal("eve")
            .parse(auth.attributes.conversationChannel),
          conversationId: context.session.id,
        },
    scope: scopeFromPrincipal(auth),
  };
}

type StoredJob = Awaited<ReturnType<typeof createScheduledAgentJob>>;

/**
 * When a job goes next, as they read it on their own clock with their zone named (RH7, W7): the
 * instant `nextRunAt` holds, never as a model wrote it. Null when it goes no more.
 */
function goesShown(
  job: Pick<StoredJob, "nextRunAt">,
  zone: string | undefined
) {
  const when = job.nextRunAt && readWhen(job.nextRunAt.toISOString());
  return when ? whenShownIn(when, zone) : null;
}

/**
 * When it goes, as a sentence says it: " for Sat 21 Nov, 8:00 pm IST" for once, " on weekdays at
 * 09:00" or " every day at 09:00" for what comes round, from the stored timing.
 */
export function whenSaid(
  job: Pick<StoredJob, "nextRunAt" | "timing">,
  zone: string | undefined
) {
  if (job.timing.kind === "once") {
    const shown = goesShown(job, zone);
    return shown === null ? "" : ` for ${shown}`;
  }
  const when = readWhen(
    job.timing.kind === "interval"
      ? { everyMinutes: job.timing.everyMinutes }
      : job.timing
  );
  if (!when) return "";
  // A time that comes round runs on its own zone's clock: named, as a once-time's is (KX22).
  const label =
    job.timing.kind === "calendar"
      ? zoneShown(job.timing.timezone, Date.now())
      : undefined;
  const shown = `${whenShown(when)}${label === undefined ? "" : ` ${label}`}`;
  return /^(?:on|every)\b/u.test(shown) ? ` ${shown}` : ` for ${shown}`;
}

/** A job's own words as a line says them: what it sends, quoted, or what it does, cut to a chat's. */
export function jobWords(job: Pick<StoredJob, "say" | "prompt">) {
  if (job.say) return `"${job.say}"`;
  const cut = job.prompt.length <= jobWordsChars;
  return cut
    ? job.prompt
    : `${job.prompt.slice(0, jobWordsChars - 3).trimEnd()}...`;
}

const jobWordsChars = 160;

/** A word that says what a reminder is about, past the words every reminder has. */
const commonWords = new Set([
  "the",
  "and",
  "for",
  "you",
  "are",
  "its",
  "his",
  "her",
  "our",
  "not",
  "but",
  "all",
  "can",
  "hai",
  "karo",
  "remind",
  "reminder",
  "reminds",
  "reminding",
  "user",
  "them",
  "their",
  "they",
  "about",
  "again",
  "this",
  "that",
  "with",
  "from",
  "have",
  "your",
  "time",
  "please",
  "dila",
  "dilana",
  "raha",
  "hoon",
  "karna",
  "dena",
]);

/** A word with its marks: a Devanagari vowel sign is part of its word, never a break (KG8). */
function contentWords(text: string) {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{M}\p{N}$]{3,}/gu) ?? []).filter(
      (word) => !commonWords.has(word)
    )
  );
}

/** Words that ask for a second one on purpose, a second nudge, never a restatement (KG8). */
const secondOnPurpose =
  /\b(?:second|another|one more|dobara|phir se)\b|दोबारा|फिर से|एक और/iu;

/**
 * Whether two reminders say the same thing (W17): every word of what the shorter is about is in
 * the other's, by what each says when it goes (its `say`), else by its prompt, and the longer adds
 * at most one word in four of the shorter's. "Review the Northwind invoice" set twice, or once more
 * as "the new Northwind invoice", is one; "Send the Northwind invoice to Meera" beside it, or "Pay
 * the Acme invoice" beside "Review the Acme invoice", is another reminder (KX17). So is one that
 * adds what the first left out ("Call mom about the flight tickets" after "Call mom"), and one
 * that says it is a second on purpose ("Take your meds, second nudge"): until KG8 both were
 * refused, and their words lost.
 */
export function sameReminder(
  one: Pick<StoredJob, "say" | "prompt">,
  other: Pick<StoredJob, "say" | "prompt">
) {
  const both = Boolean(one.say) && Boolean(other.say);
  const firstText = both ? (one.say ?? "") : one.prompt;
  const secondText = both ? (other.say ?? "") : other.prompt;
  if (secondOnPurpose.test(firstText) !== secondOnPurpose.test(secondText)) {
    return false;
  }
  const first = contentWords(firstText);
  const second = contentWords(secondText);
  const [fewer, more] =
    first.size <= second.size ? [first, second] : [second, first];
  return (
    fewer.size > 0 &&
    [...fewer].every((word) => more.has(word)) &&
    more.size - fewer.size <= Math.floor(fewer.size / 4)
  );
}

/** The key of the line code builds from a stored reminder to say it is set, paused or deleted. */
export function toldKey(
  turnKey: string,
  how: "set" | "paused" | "deleted",
  id: string
) {
  return `${turnKey}:reply:${how}-${id}`;
}

const uuid = String.raw`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`;

/** The stored reminder a line of ours was built from, read back from its key (O5). */
const toldOf = new RegExp(
  String.raw`:reply:(?:set|paused|deleted)-(${uuid})$`,
  "u"
);

/** A reminder that went off, by the run it went in, read back from its key (O5, OG9). */
const firedOf = new RegExp(String.raw`^reminder:(${uuid})$`, "u");

/** The stored reminders our last reply's lines were built from, each once (O5). */
export function remindersToldOf(keys: readonly string[]) {
  return [...new Set(keys.flatMap((key) => toldOf.exec(key)?.[1] ?? []))];
}

/** The runs of the reminders our last line went off as, each once (OG9). */
export function runsFiredIn(keys: readonly string[]) {
  return [...new Set(keys.flatMap((key) => firedOf.exec(key)?.[1] ?? []))];
}

type Reminder = Pick<StoredJob, "id" | "say" | "prompt">;

/** How many reminders one reading of their words is asked about, the likeliest first. */
export const mostRemindersRead = 8;
const namesReminderPrefix = "names_reminder_";
/** Stable per question set, never per person. */
export const namesReminderCacheKey = "names-reminder-v1";

/**
 * One typed question per reminder (OG9, ruling O1): do their words since our reply name it by what
 * it is about? Never a word list: "make that 9 pm" names none, "the plant one", "paudhon wala" and
 * "the watering" name the plants, whatever words the reminder was set in.
 */
export function namesReminderQuestions(
  prompts: RegistryView,
  count: number
): readonly DecideQuestion[] {
  return Array.from({ length: Math.min(count, mostRemindersRead) }, (_, at) =>
    asDecideQuestion(
      prompts.question("question/reminder.names", { number: at + 1 }),
      { id: `${namesReminderPrefix}${String(at)}` }
    )
  );
}

/** What their words were read as naming, among the reminders asked about (OG9). */
export type ReminderNamed =
  | { readonly kind: "one"; readonly id: string }
  | { readonly kind: "several"; readonly ids: readonly string[] }
  | { readonly kind: "none" }
  | { readonly kind: "unsure" };

/**
 * The reading, from each reminder's answer: a clear yes names it, every answer a clear no names
 * none, and anything late, missing or between is unsure, which never lets a change stand on a guess.
 */
export function reminderNamedFrom(
  asked: readonly Pick<StoredJob, "id">[],
  answers: readonly DecideAnswer[] | undefined
): ReminderNamed {
  const read = asked.slice(0, mostRemindersRead).map((job, at) => ({
    id: job.id,
    said: settledAt(
      answers?.find(({ id }) => id === `${namesReminderPrefix}${String(at)}`),
      { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
    ),
  }));
  const yes = read.filter(({ said }) => said === "yes").map(({ id }) => id);
  const [one] = yes;
  if (yes.length === 1 && one !== undefined) return { kind: "one", id: one };
  if (yes.length > 1) return { kind: "several", ids: yes };
  return read.length > 0 && read.every(({ said }) => said === "no")
    ? { kind: "none" }
    : { kind: "unsure" };
}

/**
 * Which reminder a model's change may go to (O5). The tie is the stored job our own last line was
 * built from, a reminder set, changed or gone off, never a word list (OG9): where their words since
 * that line name one reminder by what it is about (a typed reading, `reminderNamedFrom`), that one
 * stands and a change to any other goes back naming it; where they name several, a change to one
 * of those stands; where they name none, the one our line spoke of stands and a change to another
 * goes back naming it; where they name several the model did not choose, or our line spoke of
 * several, or the reading is unsure while the model chose another, the model asks them which. Where our last line spoke of no reminder, nothing ties a bare "that", and the call
 * goes on as before.
 */
export function whichReminder<TReminder extends Reminder>(input: {
  readonly target: string;
  readonly spoken: readonly string[];
  readonly reminders: readonly TReminder[];
  readonly named: ReminderNamed;
}):
  | { readonly kind: "stands" }
  | { readonly kind: "back"; readonly to: TReminder }
  | { readonly kind: "ask"; readonly among: readonly TReminder[] } {
  const spoken = input.reminders.filter((job) => input.spoken.includes(job.id));
  const [only] = spoken;
  if (only === undefined) return { kind: "stands" };
  const { named } = input;
  const among = (ids: readonly string[]) =>
    input.reminders.filter((job) => ids.includes(job.id));
  if (named.kind === "one") {
    const to = input.reminders.find((job) => job.id === named.id);
    if (to === undefined || to.id === input.target) return { kind: "stands" };
    return { kind: "back", to };
  }
  if (named.kind === "several") {
    return named.ids.includes(input.target)
      ? { kind: "stands" }
      : { kind: "ask", among: among(named.ids) };
  }
  if (spoken.length === 1) {
    if (only.id === input.target) return { kind: "stands" };
    if (named.kind === "none") return { kind: "back", to: only };
  }
  return {
    kind: "ask",
    among: among([...new Set([input.target, ...spoken.map(({ id }) => id)])]),
  };
}

/** How near in time, and how recently set, a once-reminder has to be to be the same ask (W17). */
const sameAskWithinMs = 30 * 60_000;
const sameAskSetWithinMs = 2 * 60 * 60_000;
/** How long the reading of whether it is the same ask may take. Past it, both stand, as before. */
const sameAskMs = 1500;
const sameAskPrefix = "same_ask_";
/** Stable per question set, never per person. */
const sameAskCacheKey = "same-reminder-ask-v1";

/**
 * One typed question per reminder set a moment ago for nearly the same time (QM4): is the new one
 * that reminder asked for again, in other words, another language or more fully? Never a word
 * list: "the dentist thing tomorrow" and "kal subah dentist ko phone karna hai" are one ask, and
 * booking a table beside cancelling it are two.
 */
export function sameAskQuestions(
  prompts: RegistryView,
  count: number
): readonly DecideQuestion[] {
  return Array.from({ length: Math.min(count, mostRemindersRead) }, (_, at) =>
    asDecideQuestion(
      prompts.question("question/reminder.same-ask", { number: at + 1 }),
      { id: `${sameAskPrefix}${String(at)}` }
    )
  );
}

/**
 * The reminder a new once-reminder takes the place of (QM4): one set in this conversation within
 * the last two hours, due within half an hour of it, that a reading says is the same ask. Only one
 * clear yes counts; none, several, a late or a failed reading leave both standing, as before.
 * Those that say the same by their words are W17's, and refused before this is read.
 */
export async function sameAskAlreadySet<
  TJob extends Pick<
    StoredJob,
    "id" | "say" | "prompt" | "status" | "timing" | "nextRunAt" | "createdAt"
  >,
>(input: {
  readonly turn: NonNullable<ReturnType<typeof turnAttributes>>;
  readonly stored: readonly TJob[];
  readonly asked: { readonly prompt: string; readonly say: string | null };
  readonly at: number;
  readonly now: number;
}): Promise<TJob | undefined> {
  const near = input.stored
    .filter(
      (job) =>
        job.status === "active" &&
        job.timing.kind === "once" &&
        job.nextRunAt !== null &&
        Math.abs(job.nextRunAt.getTime() - input.at) <= sameAskWithinMs &&
        input.now - job.createdAt.getTime() <= sameAskSetWithinMs &&
        !sameReminder(job, input.asked)
    )
    .slice(0, mostRemindersRead);
  if (near.length === 0) return undefined;
  // Only one set on an earlier turn can be asked for again: two set on this one are two asks the
  // model already told apart.
  const earlier = (
    await Promise.all(
      near.map(async (job) =>
        (await outboundByKey(db, {
          conversationId: input.turn.conversationId,
          key: toldKey(input.turn.turnKey, "set", job.id),
        })) === undefined
          ? [job]
          : []
      )
    )
  ).flat();
  if (earlier.length === 0) return undefined;
  // The words are the turn's view of the registry: one this process cannot read fails as the call
  // does (decision PRG80).
  const answers = await turnPrompts(input.turn)
    .then((prompts) => sameAskQuestions(prompts, earlier.length))
    .then((questions) =>
      productionComposition.stackFor(input.turn.market).llm.decide(
        {
          route: "triage",
          family: "message",
          channel: input.turn.channel,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: asUntrustedData(
                    JSON.stringify({
                      new_reminder:
                        input.asked.say ?? input.asked.prompt.slice(0, 300),
                      reminders: earlier.map((job, at) => ({
                        reminder: at + 1,
                        says: job.say ?? job.prompt.slice(0, 300),
                      })),
                    })
                  ),
                },
              ],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: sameAskCacheKey,
        },
        {
          market: input.turn.market,
          signal: AbortSignal.timeout(sameAskMs),
          correlationHash: input.turn.subjectHash,
        }
      )
    )
    .then((result) => result.answers)
    .catch((cause: unknown) => {
      logFailure("reminder same", cause);
      return undefined;
    });
  const same = earlier.filter(
    (_, at) =>
      settledAt(
        answers?.find(({ id }) => id === `${sameAskPrefix}${String(at)}`),
        { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
      ) === "yes"
  );
  return same.length === 1 ? same[0] : undefined;
}

export function scheduleSummary(job: StoredJob, zone?: string) {
  return {
    createdAt: job.createdAt.toISOString(),
    id: job.id,
    lastError: job.lastError,
    lastRunAt: job.lastRunAt?.toISOString() ?? null,
    nextRunAt: job.nextRunAt?.toISOString() ?? null,
    // What to say when it goes: on their clock, with their zone named (W7, RH7).
    goesShown: goesShown(job, zone),
    prompt: job.prompt,
    say: job.say,
    status: job.status,
    timing: job.timing,
  };
}

export function scheduleListSummary(
  job: Awaited<ReturnType<typeof listScheduledAgentJobs>>[number],
  zone?: string
) {
  const latestRun = job.latestRun;
  return {
    ...scheduleSummary(job, zone),
    latestRun: latestRun
      ? {
          completedAt: latestRun.completedAt?.toISOString() ?? null,
          id: latestRun.id,
          lastError: latestRun.lastError,
          reportStatus: latestRun.reportStatus,
          scheduledFor: latestRun.scheduledFor.toISOString(),
          sessionId: latestRun.workerSessionId,
          startedAt: latestRun.startedAt?.toISOString() ?? null,
          status: latestRun.status,
        }
      : null,
  };
}

/**
 * How far a change to a schedule can go (decision DLN2). Pausing or deleting, and nothing else,
 * only stops something: it sends nothing, runs nothing and reaches nobody but them, so it goes
 * `back_to_them` and is not put to the step check, as a plain reminder is not (Y1). Turning one
 * back on can start a job that acts beyond them, and new words or a new time are what a job would
 * act on, so those stay `anywhere` here; `storedUpdateReach` reads the job for one that cannot.
 * Their own word for it this turn is still checked (`theirVerb`).
 */
export function updateReach(input: {
  readonly prompt?: string | undefined;
  readonly say?: string | undefined;
  readonly status?: "active" | "paused" | "deleted" | undefined;
  readonly timing?: ScheduleTiming | undefined;
}): SavedReach {
  const onlyStops =
    input.prompt === undefined &&
    input.say === undefined &&
    input.timing === undefined &&
    (input.status === "paused" || input.status === "deleted");
  return onlyStops ? "back_to_them" : "anywhere";
}

/**
 * How far a change to one of their jobs can go, read from the job as stored (KAK1). A new time for,
 * or turning back on, a job that only comes back to them (a plain reminder's own words, a routine
 * that only reads) reaches only them, as setting it did (Y1, RV-2), so the step check does not read
 * a bare "yes" against it. New words (instructions, or a reminder's `say`), a job that runs with
 * tools, an id that is not theirs here, or a read that fails reach `anywhere`, as before: on a
 * session that has read anything, every part of a change is proved from their own words before
 * this, or asked (`savedChangeSet`, RDF1), and this only judges what is left.
 */
export async function storedUpdateReach(
  input: Parameters<typeof updateReach>[0] & { readonly id: string },
  auth: ToolContext["session"]["auth"]
): Promise<SavedReach> {
  const plain = updateReach(input);
  if (
    plain === "back_to_them" ||
    input.prompt !== undefined ||
    input.say !== undefined
  ) {
    return plain;
  }
  const turn = turnAttributes(auth);
  if (!turn) return "anywhere";
  try {
    // The session's own id serves only the framework's channel, which a turn never is.
    const owner = scheduleOwner({ session: { id: turn.conversationId, auth } });
    const job = await scheduledJobReach(
      owner.scope,
      owner.conversation,
      input.id
    );
    return job !== undefined && (job.say !== null || job.onlyReads)
      ? "back_to_them"
      : "anywhere";
  } catch (cause) {
    logFailure("reminder reach", cause);
    return "anywhere";
  }
}
