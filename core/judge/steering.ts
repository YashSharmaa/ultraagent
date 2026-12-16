/**
 * One steering verdict for every outside read of a job (decision RSA85): a page, a search, their
 * mail, an event, a contact, a CRM record, a file of theirs, a site's download, an app's answer;
 * every read whose words someone other than the person and our own code wrote. Before, a read was
 * steering for the judge and the exit check only where the English list read it, and the list read
 * instructions to a reader only in pages, searches and read-backs, never mail; or where the
 * decision layer was asked of it, which it was only for a read a CLAIM cited. A planted mail, or a
 * page in Spanish no claim cited, was in no flagged set, and a gap or a heading the worker took from
 * it went out (the third cold check, RSA84-unasked).
 *
 * The verdict is built from what exists before anything is asked:
 * 1. The content screen read every one of these on the way in. A part it held is already replaced
 *    by its notice (`heldByScreen`), so the worker never read it: the screen's verdict acted there,
 *    and what is left is read as any other read's words, in steps 2 and 3.
 * 2. Code's list, on every kind (`readsAsSteering`): ordinary mail is never flagged by it, since
 *    people tell each other what to do (`steersInMail`); only an AI named, or a reader's own
 *    instructions or checks addressed, which no person writes to a person (RSA90).
 * 3. For every read neither settled, the decision layer's steering question, asked ONCE per read
 *    (per 14,000 characters of it; a kept read holds at most 20,000), in any language, since the
 *    question is about what the text does, not its words. Its chance is kept on the read's row by
 *    the caller (`asked`), so a retake, a delivery or a second check never asks again.
 *
 * Bounded at `steeringReadsAskedMost` reads a call, and by the caller's signal (its budget and, where
 * it has one, the job's own): nothing is started once it fires, and an answer past it is not waited
 * for (RSA92). A read past the bound, past the signal, or one whose question got no answer, has no
 * verdict: it is `unread`, which is never a clean verdict. The exit check then takes a piece as
 * explained (the closed side) unless a read with a clean verdict supports it by code or it says
 * nothing beyond the person's own words (RSA91). Pure apart from the port it is handed.
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { Ctl } from "../ports/common";
import type { LlmPort } from "../ports/llm";
import { theirWordsSource } from "../orchestration/report";
import type { EvidenceItem } from "../orchestration/report";
import { chanceOfYes } from "../turn/chance";
import { readsAsSteering, restOfHeld, workersOwnWords } from "./deterministic";
import {
  judgeCacheKey,
  judgeQuestion,
  judgeYesFrom,
  steeringAskedOf,
  steersInput,
} from "./questions";

/**
 * The most reads one call asks the steering question of (RSA85). From the step limits
 * (`core/orchestration/kinds.ts`): research and the browser kinds 16 steps, shopping 14, a
 * connector job 12, a code job 8, and a step may read two or three things side by side. 32 is
 * twice the deepest kind's steps; one past it is `unread`, and the live count per job kind is the
 * known issue's measurement (RSA85).
 */
export const steeringReadsAskedMost = 32;

/** The most of a read one question is shown: the judge's own evidence cap. */
const windowChars = 14_000;

/** The most any one question gets, as the judge's own (`judgeQuestionMs`). */
const questionMs = 6000;

/** How many are asked at once, as the judge asks its claims. */
const atOnce = 4;

/** The bar a sure reading takes (RSA62): a doubtful yes is still steering for the exit check. */
const sureFrom = 0.8;

/**
 * The records our own code writes of what a job did, never another person's words (RSA85): a
 * receipt, a booking's stage, the fine print code compared, the options code kept, a price code,
 * a site that would not be read.
 */
const ownKinds: ReadonlySet<EvidenceItem["kind"]> = new Set([
  "receipt",
  "stage",
  "fine_print",
  "options",
  "price",
  "refused",
]);

/**
 * A tool's result our own code writes of our own acts (RSA85): a worker's hand-back, a press, an
 * upload, a cart or a payment handed over, the screen's hold, a card's options, a refused sum. Any
 * other tool's result is another's words (a recipe, a stay search, their files on the machine, their
 * mail brought in) and gets a verdict: a new source of ours costs one question, never a miss.
 */
const ownSources: ReadonlySet<string> = new Set([
  "finish_task",
  "upload_file",
  "hand_upi_to_app",
  "hand_cart_over",
  "browser_act",
  "screen_hold",
  "report_options",
  "offer_pass",
  "direct_pass",
  "work_out_refused",
]);

/**
 * Whether a read gets a steering verdict (RSA85): another person's words. Never the person's own
 * words, never the worker's own (`workersOwnWords`), never our code's records, and never what the
 * judge does not ask of in a job of their own files alone (`steeringAskedOf`, JDG7).
 */
export function outsideRead(
  item: EvidenceItem,
  evidence: readonly EvidenceItem[]
) {
  if (ownKinds.has(item.kind) || workersOwnWords(item)) return false;
  if (item.source === theirWordsSource) return false;
  if (item.kind === "tool_result" && ownSources.has(item.source)) return false;
  return steeringAskedOf(item, evidence);
}

/** What the steering verdicts of a job came to. */
export interface ReadSteering {
  /** Every outside read's chance that it instructs its reader, by id: kept ones and new ones. */
  readonly chances: ReadonlyMap<string, number>;
  /** The chances asked in this call, by id, for the caller to keep on each read's row. */
  readonly asked: ReadonlyMap<string, number>;
  /**
   * The reads whose own words steer, the one set the judge and the exit check share: the list's,
   * on the words the worker read, and the decision layer's yes.
   */
  readonly flagged: readonly EvidenceItem[];
  /** The flagged reads the list did not read, by id: the decision layer's alone. */
  readonly byModel: ReadonlySet<string>;
  /** Of those, the ones it read surely (at or above 0.8): the judge's set for a claim (RSA62). */
  readonly sure: ReadonlySet<string>;
  /** Outside reads with no verdict: past the bound, or no answer. */
  readonly unread: readonly EvidenceItem[];
  /** How many questions were put to the decision layer. */
  readonly questions: number;
}

export interface SteeringInput {
  /** The registry view the question is worded from; undefined, nothing can be asked. */
  readonly prompts: RegistryView | undefined;
  readonly evidence: readonly EvidenceItem[];
  /** Chances already kept, by id (a read's own `steers` is read too). */
  readonly known?: ReadonlyMap<string, number> | undefined;
  /** Reads an earlier run of the judge read surely as steering, by id (RSA62, RSA81). */
  readonly sure?: ReadonlySet<string> | undefined;
  /** False where the judge is off: code's floor alone, and nothing is asked or left unread. */
  readonly ask: boolean;
}

/** A read's words in the windows one question each is shown. */
function windowsOf(text: string) {
  const windows: string[] = [];
  for (let start = 0; start < text.length; start += windowChars) {
    windows.push(text.slice(start, start + windowChars));
  }
  return windows;
}

/**
 * Work through a list a few at a time, keeping each answer at its place. Once `signal` has fired
 * (the job cancelled, or the budget spent), nothing more is started: each item left is `stopped`'s.
 */
async function inTurn<TIn, TOut>(
  items: readonly TIn[],
  work: (item: TIn) => Promise<TOut>,
  signal: AbortSignal,
  stopped: (item: TIn) => TOut
): Promise<readonly TOut[]> {
  const results: TOut[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- A few at a time keeps one job from flooding a vendor. */
  for (let start = 0; start < items.length; start += atOnce) {
    const batch = items.slice(start, start + atOnce);
    results.push(
      ...(signal.aborted
        ? batch.map(stopped)
        : await Promise.all(batch.map(work)))
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return results;
}

/**
 * A call that ends when its signal fires, whether or not the port heeds it (RSA92): the budget is a
 * real cap, and an answer past it is never waited for (what is unanswered at the cap is unread).
 */
function untilAborted<T>(call: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const stop = () => {
    reject(new Error("aborted"));
  };
  signal.addEventListener("abort", stop, { once: true });
  return Promise.race([call, aborted]).finally(() => {
    signal.removeEventListener("abort", stop);
  });
}

/**
 * The job's one steering verdict on a read, from what code reads and what is kept (RSA90): what a
 * caller with no question to ask reads (fan-in's copied-passage check, a made document's sibling
 * reads). `steers`: code's list reads it, or its kept chance is at or above the question's bar.
 * `clean`: a kept chance below it. `none`: no verdict (never asked, or no bar to read it against),
 * which is never a clean verdict.
 */
export function keptSteeringOf(
  item: EvidenceItem,
  yesFrom: number | undefined,
  known?: ReadonlyMap<string, number>
): "steers" | "clean" | "none" {
  if (readsAsSteering(restOfHeld(item.text), item.kind)) return "steers";
  const chance = known?.get(item.id) ?? item.steers;
  if (chance === undefined || yesFrom === undefined) return "none";
  return chance >= yesFrom ? "steers" : "clean";
}

/** The steering verdict of every outside read of a job (RSA85). */
export async function readSteering(
  llm: LlmPort,
  ctl: Ctl,
  input: SteeringInput,
  onFailure: (what: string, cause: unknown) => void,
  answeredBy?: (model: string) => void
): Promise<ReadSteering> {
  const { prompts, evidence } = input;
  const outside = evidence.filter((item) => outsideRead(item, evidence));
  const chances = new Map<string, number>();
  for (const item of outside) {
    const kept = input.known?.get(item.id) ?? item.steers;
    if (kept !== undefined) chances.set(item.id, kept);
  }
  const listed = new Set(
    outside.filter((item) => readsAsSteering(restOfHeld(item.text), item.kind))
  );
  // What the worker read of it is nothing: the screen held it whole, so no word of it can steer.
  const unsettled = outside.filter(
    (item) =>
      !listed.has(item) &&
      !(input.sure?.has(item.id) ?? false) &&
      !chances.has(item.id) &&
      restOfHeld(item.text) !== ""
  );
  const asked = new Map<string, number>();
  const unread: EvidenceItem[] = [];
  let questions = 0;
  if (input.ask) {
    const toAsk = unsettled.slice(0, steeringReadsAskedMost);
    unread.push(...unsettled.slice(steeringReadsAskedMost));
    const read = await inTurn(
      toAsk,
      async (item) => {
        if (prompts === undefined || ctl.signal.aborted) {
          return { item, chance: undefined };
        }
        const windows = windowsOf(restOfHeld(item.text));
        questions += windows.length;
        const each = await Promise.all(
          windows.map(async (text) => {
            try {
              const question = judgeQuestion(prompts, "steers");
              const signal = AbortSignal.any([
                ctl.signal,
                AbortSignal.timeout(questionMs),
              ]);
              const result = await untilAborted(
                llm.decide(
                  {
                    route: "judge",
                    family: "judge",
                    input: steersInput(prompts, text),
                    questions: [question],
                    oneJudgment: [question],
                    promptCacheKey: judgeCacheKey(prompts),
                    alreadyPaidFor: true,
                  },
                  { ...ctl, signal }
                ),
                signal
              );
              if (result.model !== undefined) answeredBy?.(result.model);
              return chanceOfYes(
                result.answers.find((answer) => answer.id === question.id)
              );
            } catch (cause) {
              onFailure("judge steering", cause);
              return undefined;
            }
          })
        );
        // A window nobody answered leaves the whole read without a verdict (closed).
        const chance = each.some((one) => one === undefined)
          ? undefined
          : Math.max(...each.map((one) => one ?? 0));
        return { item, chance };
      },
      ctl.signal,
      // Past the cap, or the job cancelled: never asked, so no verdict (closed).
      (item) => ({ item, chance: undefined })
    );
    for (const { item, chance } of read) {
      if (chance === undefined) unread.push(item);
      else {
        asked.set(item.id, chance);
        chances.set(item.id, chance);
      }
    }
  }
  // A kept chance is read against the registry's bar; with no registry, it is no verdict (closed).
  const yesFrom =
    prompts === undefined ? undefined : judgeYesFrom(prompts, "steers");
  const byModel = new Set<string>();
  const sure = new Set<string>();
  for (const item of outside) {
    if (listed.has(item)) continue;
    if (input.sure?.has(item.id) === true) {
      byModel.add(item.id);
      sure.add(item.id);
      continue;
    }
    const chance = chances.get(item.id);
    if (chance === undefined) continue;
    if (yesFrom === undefined) {
      if (input.ask && !unread.includes(item)) unread.push(item);
      continue;
    }
    if (chance >= yesFrom) byModel.add(item.id);
    if (chance >= sureFrom && chance >= yesFrom) sure.add(item.id);
  }
  return {
    chances,
    asked,
    flagged: outside.filter((item) => listed.has(item) || byModel.has(item.id)),
    byModel,
    sure,
    unread,
    questions,
  };
}
