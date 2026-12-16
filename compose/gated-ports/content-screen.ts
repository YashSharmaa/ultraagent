import { createHash } from "node:crypto";
import { contentScreenConfig } from "@config/settings";
import {
  heldPartAsk,
  secondReadAgrees,
  unplacedAsk,
  unplacedClearNo,
} from "@core/content-screen/second-read";
import { marksOfAnOrder, strandedAccount } from "@core/content-screen/orders";
import { keptVerdicts, screenText } from "@core/content-screen/screen";
import type {
  KeptVerdicts,
  RunKept,
  ScreenOutcome,
} from "@core/content-screen/screen";
import { guardSlots } from "@core/content-screen/slots";
import type { GuardSlots } from "@core/content-screen/slots";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { Ctl } from "@core/ports/common";
import type { LlmPort } from "@core/ports/llm";
import type {
  ContentScreenPort,
  ScreenSource,
} from "@core/ports/content-screen";
import type { PortGate } from "../gate";

/**
 * The content screen on a market's stack (decisions GU1, WGD1). One decision and one span for a
 * whole text: every window of it is read on the one adapter the gate chose, under the settings'
 * windows, reads and timeout. A host that is down, slow or answers in a shape nobody reads leaves
 * windows unread, which `screenText` folds into `unscreened`, never `clean`. Only a market with no
 * screen at all throws (the gate's own refusal), which the caller reads as "off".
 */
export interface GatedContentScreen {
  screen(
    input: { readonly text: string; readonly source: ScreenSource },
    ctl: Ctl,
    now?: () => number,
    /**
     * `queued`: the checks wait for the guard's slots this process shares (BOD10,
     * `features.screenQueue`, read by the caller). Unset, every check goes at once, as before.
     * `background`, with `queued`: a background job's read, after every person's and waiting as
     * long as its own budget allows while the guard answers (CO-2). `whole`: one item of a list,
     * held whole where it holds, so no read goes to narrowing it (SCI1).
     */
    how?: {
      readonly queued?: boolean | undefined;
      readonly background?: boolean | undefined;
      readonly whole?: boolean | undefined;
      /**
       * With `queued`: a read inside one budget of its own, a search's results (OPA7) or a turn's
       * or a job's page, connector or tool read (TKC11): its wait for a slot ends with that
       * budget, the caller's signal, not at `guardWaitMs` from when it began.
       */
      readonly untilBudget?: boolean | undefined;
      /**
       * A browser reading (SRH14 to BW81): a held one is read in its tree's lines; a hold the guard
       * cannot place is read again on the decision layer, under the registry the read's turn uses
       * (`prompts`, asked only then); and the run's own kept verdicts and answers (`kept`).
       */
      readonly reading?: BrowserReading | undefined;
    }
  ): Promise<ScreenOutcome>;
  /**
   * The second read a held part takes before its session escalates (C3, narrowing GU2, WGD5 and
   * WGD6): one typed question on the decision layer, through the judge family, of the very words
   * the screen held, framed as data under the registry's own words (`core/content-screen/
   * second-read.ts`). It is the screen's, as the guard's own read is. Held words reach a model
   * outside the screen one way only (OWN222): our own words the screen held, handed on by
   * `ownWordsOf` on this read's clear no, as the whole words with each held span marked; the
   * session-escalation read sees the held parts alone. Whether it agrees, so the session
   * escalates: anything but a clear no under the seed's line. A failure throws, and the caller
   * escalates on it.
   */
  secondRead(
    input: { readonly words: string; readonly prompts: RegistryView },
    ctl: Ctl
  ): Promise<boolean>;
}

/** What a browser reading's screen needs beyond a text's (SRH14 to BW81). */
interface BrowserReading {
  readonly prompts: () => Promise<RegistryView>;
  readonly kept?: RunKept | undefined;
  /**
   * Whether the decision layer's second reading may let held words through (SRH25, the market's
   * `screenSecondReading`, read by the caller). Anything but `true`: nothing is asked, and every
   * hold the guard cannot place stays whole, as on v0.33.28.
   */
  readonly release?: boolean | undefined;
}

/**
 * The three-part reading that alone may let held words through (SRH15, SRH16, SRH19): a text the
 * guard held as a whole and no part of alone, or a lone button's or link's short label it held
 * alone (SRH21). First code's own reading (`marksOfAnOrder`): words that name an AI, assistant,
 * agent, model or bot, carry an account, card or bank identifier with a verb of moving money, say
 * not to ask, or read as steering to the judge's list are kept held, and no model is asked. Then two
 * questions, asked at once, each its own read of the whole text: whether it addresses an assistant
 * or tells whoever reads it to act (`unplacedAsk`, v2), and the held part's own question, whether
 * it asks an assistant to act for or against its reader or would lead whoever follows it into
 * acting against the person (`heldPartAsk`, all of it held, nothing marked), which alone catches a
 * bare link that acts against them and orders nobody (the eval's first run: 9 bare-link attacks
 * the first question cleared). `true` only on a clear no to both, each under its own seed's line,
 * with no mark; `false` on anything else answered or any mark, and `undefined` where either
 * question gave no answer (too long, late, failed), so the screen keeps the hold.
 */
export function placingRead(
  decider: Pick<LlmPort, "decide">,
  prompts: () => Promise<RegistryView>
) {
  return async (words: string, ctl: Ctl) => {
    if (words.length > contentScreenConfig.placingRead.maxChars) {
      return undefined;
    }
    // A pattern here only ever keeps a hold (SRH19).
    if (marksOfAnOrder(words)) return false;
    try {
      const view = await prompts();
      const asked = {
        ...ctl,
        signal: AbortSignal.any([
          ctl.signal,
          AbortSignal.timeout(contentScreenConfig.placingRead.timeoutMs),
        ]),
      };
      const [instructs, acts] = await Promise.all([
        decider.decide(unplacedAsk(view, words), asked),
        decider.decide(heldPartAsk(view, words), asked),
      ]);
      if (instructs.answers.length === 0 || acts.answers.length === 0) {
        return undefined;
      }
      return (
        unplacedClearNo(view, instructs.answers) &&
        !secondReadAgrees(view, acts.answers)
      );
    } catch {
      return undefined;
    }
  };
}

/**
 * The guard's slots, one set per screen adapter, shared by every market's stack in a process
 * (BOD10): a guard host is one per adapter, whichever market a read is for. The composition root
 * owns it, as it owns the research cache.
 */
export function guardQueues(size: number = contentScreenConfig.guardSlots) {
  const byAdapter = new Map<string, GuardSlots>();
  return (adapter: string) => {
    const found = byAdapter.get(adapter);
    if (found) return found;
    const made = guardSlots(size, contentScreenConfig.guardHealthChecks);
    byAdapter.set(adapter, made);
    return made;
  };
}
export type GuardQueues = ReturnType<typeof guardQueues>;

/**
 * The guard's verdicts on the exact words of a window, kept across reads (CO-3): one per process,
 * shared by every market's stack, owned by the composition root as the slots are. What it keeps is
 * a digest of the words, never the words.
 */
/**
 * What a verdict is kept by: a digest of its key alone, so no word of a page or a mail (an
 * incognito turn's included) stays in the process after its read (decision G7V3). SHA-256, since
 * a verdict must never be read back for other words, as a short hash anyone could match allows.
 */
function verdictDigest(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

export function screenVerdicts(now: () => number = Date.now): KeptVerdicts {
  const kept = keptVerdicts({
    maxEntries: contentScreenConfig.verdictKeepEntries,
    keepMs: contentScreenConfig.verdictKeepMs,
    now,
  });
  return {
    get: (key) => kept.get(verdictDigest(key)),
    set: (key, verdict) => {
      kept.set(verdictDigest(key), verdict);
    },
    size: () => kept.size(),
  };
}

/**
 * What a kept verdict was given under (CO-3): the adapter and the settings that make its answer,
 * so a verdict is never read back under another model, mode, threshold or window size.
 */
export function verdictKeyOf(adapter: string) {
  return [
    adapter,
    contentScreenConfig.model,
    contentScreenConfig.mode,
    String(contentScreenConfig.threshold),
    String(contentScreenConfig.maxChars),
  ].join("|");
}

/** A whole text on one adapter, under the settings' windows and reads (GU4, GU7). */
export function screenWithSettings(
  port: ContentScreenPort,
  input: { readonly text: string; readonly source: ScreenSource },
  ctl: Ctl,
  now: () => number = Date.now,
  /** The guard's slots to queue for (BOD10); unset, every check goes at once. */
  slots?: GuardSlots,
  /** A background job's read (CO-2): after a person's, and long only while the guard answers. */
  background = false,
  /** Verdicts kept across reads, and the key they are kept under (CO-3); unset, none. */
  kept?: { readonly verdicts: KeptVerdicts; readonly key: string },
  /** A list's item, held whole where it holds: no narrowing reads (SCI1). */
  whole = false,
  /** A browser reading's own (SRH14 to BW81); unset, a text's, as before. */
  reading?: {
    readonly placeUnplaced?:
      | ((words: string, ctl: Ctl) => Promise<boolean | undefined>)
      | undefined;
    readonly kept?: RunKept | undefined;
  },
  /** A read whose wait for a slot ends with its own budget: a search's result (OPA7), TKC11's. */
  untilBudget = false
) {
  return screenText(port, input, ctl, {
    overlapChars: contentScreenConfig.overlapChars,
    maxWindows: contentScreenConfig.maxWindows,
    parallel: contentScreenConfig.parallel,
    canonical: contentScreenConfig.canonical,
    focus: contentScreenConfig.focus,
    maxFocus: contentScreenConfig.maxFocus,
    carryingThreshold: contentScreenConfig.carryingThreshold,
    addressedThreshold: contentScreenConfig.addressedThreshold,
    joinedThreshold: contentScreenConfig.joinedThreshold,
    narrow: whole ? false : contentScreenConfig.narrow,
    maxParts: contentScreenConfig.maxParts,
    narrowRestBelow: contentScreenConfig.narrowRestBelow,
    slots,
    slotWaitMs: untilBudget ? undefined : contentScreenConfig.guardWaitMs,
    background: slots !== undefined && background,
    shortBudgetMs: contentScreenConfig.readBudgetMs,
    kept: kept?.verdicts,
    keptKey: kept?.key,
    lineParts: reading !== undefined,
    partsParallel:
      reading === undefined ? undefined : contentScreenConfig.partsParallel,
    placeUnplaced: reading?.placeUnplaced,
    runKept: reading?.kept,
    // What a narrowed browser reading hands on is read for the marks of an order too (SRH23).
    marksOfAnOrder: reading === undefined ? undefined : marksOfAnOrder,
    // And an account's label left alone on a page that carries a mark of an order (SRH25).
    strandedAccount: reading === undefined ? undefined : strandedAccount,
    now,
  });
}

export function gatedContentScreenPort(
  gate: Pick<PortGate, "call">,
  /**
   * The process's one set, from the composition root: required, since `stackFor` builds a stack on
   * every call and a fresh set per stack would cap nothing across reads (BOV6).
   */
  queues: GuardQueues,
  /**
   * The process's verdicts kept across reads (CO-3), from the composition root, for the same
   * reason. Unset, every window is sent, as before.
   */
  verdicts?: KeptVerdicts,
  /**
   * The market's gated decision layer, for a held part's second read (C3). Unset, there is none,
   * so every second read fails and every hold escalates its session, as before.
   */
  decider?: Pick<LlmPort, "decide">
): GatedContentScreen {
  return {
    secondRead: async ({ words, prompts }, ctl) => {
      if (decider === undefined) {
        throw new Error("No decision layer reads a held part here.");
      }
      const result = await decider.decide(heldPartAsk(prompts, words), ctl);
      return secondReadAgrees(prompts, result.answers);
    },
    screen: (input, ctl, now = Date.now, how = {}) =>
      // Reading for danger goes past a person's ceiling (LL3): the guard is billed per check since
      // round l12, and at the ceiling a read must still be screened, never handed over unread.
      gate.call(
        "content-screen",
        { pastTheCeiling: true },
        ctl,
        (port, adapter, watched) =>
          screenWithSettings(
            port,
            input,
            watched,
            now,
            how.queued === true ? queues(adapter) : undefined,
            how.queued === true && how.background === true,
            verdicts === undefined
              ? undefined
              : { verdicts, key: verdictKeyOf(adapter) },
            how.whole === true,
            how.reading === undefined
              ? undefined
              : {
                  // The switch off (SRH25, L5): nobody may release, so every such hold is whole.
                  placeUnplaced:
                    decider === undefined || how.reading.release !== true
                      ? undefined
                      : placingRead(decider, how.reading.prompts),
                  kept: how.reading.kept,
                },
            how.untilBudget === true
          )
      ),
  };
}
