/**
 * Background research comes back as a hosted page (wave 4, A; decision HP10), with the PDF of
 * before (DR9) only where no page can be made. The page is built by code from what the judge let
 * stand (`core/pages/research.ts`); each page a kept claim cites is read again here, only at the
 * exact address a worker read under its own gate, for its own photo and price.
 */
import { languageKeyOf } from "@core/turn/language";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { SettledLead } from "@core/orchestration/pick";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import { assemblePage } from "@core/pages/assemble";
import type { SeenPage } from "@core/pages/assemble";
import { storedPageMediaType } from "@core/pages/model";
import {
  citedPages,
  pageHoldsEvery,
  researchPageRequest,
} from "@core/pages/research";
import type { Ctl } from "@core/ports/common";
import type { TaskRow } from "@db/services/tasks";
import type { productionComposition } from "@compose/production";
import { fileLabel, keepMadeFile, madeFileDays } from "../documents/files";
import { logFailure } from "../messaging/trace";
import { pageLimits, seePage } from "./build";
import { pageZoneOf } from "./zone";

type Stack = ReturnType<typeof productionComposition.stackFor>;

const dayMs = 86_400_000;

function sameSite(from: string, to: string) {
  try {
    return new URL(from).hostname === new URL(to).hostname;
  } catch {
    return false;
  }
}

/**
 * The fixed words a research answer's lead is said in, the same in its message (RPK6). A ranking's
 * are in the language of their words where the copy has it (OWN4).
 */
export function leadWordsOf(plane: ControlPlane, request?: string) {
  const {
    pickLead,
    pickDoubt,
    pickUnsettled,
    pickCondition,
    pickNoCall,
    pickDerived,
    pickUnread,
    pickUnsettledNext,
    partNotFound,
    partDoubt,
    partAdvice,
    planLead,
    planSteps,
    planStep,
    adviceLead,
    rankingLead,
    rankingItem,
    rankingItemDoubt,
    rankingRow,
    rankingSkip,
    rankingSkipDoubt,
    caveatLine,
    rankingIn,
  } = plane.copy.tasks;
  const key = request === undefined ? undefined : languageKeyOf(request);
  const ranked = (key === undefined ? undefined : rankingIn[key]) ?? {
    rankingLead,
    rankingItem,
    rankingItemDoubt,
    rankingRow,
    rankingSkip,
    rankingSkipDoubt,
    caveatLine,
  };
  return {
    pickLead,
    pickDoubt,
    pickUnsettled,
    pickCondition,
    pickNoCall,
    pickDerived,
    pickUnread,
    pickUnsettledNext,
    partNotFound,
    partDoubt,
    partAdvice,
    planLead,
    planSteps,
    planStep,
    adviceLead,
    ...ranked,
  };
}

export async function keepResearchPage(input: {
  readonly root: TaskRow;
  readonly plane: ControlPlane;
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly kept: readonly WorkerClaim[];
  readonly hedged: readonly WorkerClaim[];
  readonly couldNotCheck: readonly string[];
  readonly evidence: readonly EvidenceItem[];
  readonly unchecked: boolean;
  /**
   * Its "What was asked": the job's own message, as `askedForFile` gives it from the job's record
   * (acceptance run 06, SXS2-P1-4). Empty leaves it off.
   */
  readonly asked: string;
  /** The pick, parts and comparison as code settled them, which the page leads with (RPK6). */
  readonly lead?: SettledLead | undefined;
  /** That the job was a comparison planned as a grid, whose first finding never leads (PBU9). */
  readonly planned?: boolean | undefined;
  /**
   * Whether made text carries another message of theirs (SXS2-P1-6): a page that would is held
   * back, as `"held"`, and never kept.
   */
  readonly holdsOther?: ((made: string) => boolean) | undefined;
}) {
  const { root, plane, stack, ctl } = input;
  try {
    const recorded = new Set(
      input.evidence.flatMap((item) => (item.url ? [item.url] : []))
    );
    const pages = citedPages(input.kept, input.evidence).slice(
      0,
      pageLimits.maxPagesRead
    );
    const rules = {
      // Only where a worker of this job read, at exactly that address.
      mayRead: (url: string) => Promise.resolve(recorded.has(url)),
      mayFollow: sameSite,
    };
    const seen = new Map<string, SeenPage>();
    for (let at = 0; at < pages.length; at += pageLimits.readsAtOnce) {
      const batch = pages.slice(at, at + pageLimits.readsAtOnce);
      /* oxlint-disable-next-line eslint/no-await-in-loop -- Batches, each one side by side. */
      const results = await Promise.all(
        batch.map((page) => seePage(stack, ctl, page.url, rules))
      );
      results.forEach((result, which) => {
        const url = batch[which]?.url;
        if (url !== undefined && result && result !== "refused") {
          seen.set(url, result);
        }
      });
    }
    const words = plane.copy.hostedPages;
    const request = researchPageRequest(
      {
        title: root.label,
        request: input.asked,
        kept: input.kept,
        hedged: input.hedged,
        couldNotCheck: input.couldNotCheck,
        evidence: input.evidence,
        unchecked: input.unchecked,
        lead: input.lead,
        leadWords: leadWordsOf(plane),
        planned: input.planned,
        words: {
          found: words.researchFound,
          compared: words.researchCompared,
          doubted: words.researchDoubted,
          gap: words.researchGap,
          asked: words.researchAsked,
          checkedNote: words.researchChecked,
          uncheckedNote: words.researchUnchecked,
        },
      },
      new Map(
        [...seen].flatMap(([url, page]) =>
          page.name === undefined ? [] : [[url, page.name] as const]
        )
      )
    );
    const days = Math.min(
      ownEntry(plane.markets, root.market)?.retention.pageDays ?? madeFileDays,
      madeFileDays
    );
    const checkedAt = Date.now();
    const leftOff = { email: words.leftOffEmail, number: words.leftOffNumber };
    const page = assemblePage(request, {
      checkedAt,
      until: checkedAt + days * dayMs,
      madeBy: fileLabel(plane, root.market),
      seen,
      zone: await pageZoneOf(root.conversationId),
      leftOff,
    });
    const json = JSON.stringify(page);
    // Never another message of theirs on it, nor in a PDF in its place (SXS2-P1-6).
    if (input.holdsOther?.(json) === true) return "held" as const;
    // The page has to hold every finding, as it shows them, or it is not what the message says it
    // is (SXS1-6). Said in the trace when it does not, so a fall back to the PDF is never silent.
    if (!pageHoldsEvery(request, page, input.kept, leftOff)) {
      logFailure(
        "research page",
        new Error("The page would not hold every finding as it shows them.")
      );
      return undefined;
    }
    return await keepMadeFile({
      stack,
      ctl,
      conversationId: root.conversationId,
      userId: root.userId,
      market: root.market,
      taskId: root.id,
      kind: "page",
      file: {
        format: "page",
        name: "page.json",
        mediaType: storedPageMediaType,
        bytes: new TextEncoder().encode(json),
      },
      title: page.title,
      page: { checkedAt, sources: page.sources },
      linkHours: days * 24,
      keepDays: days,
    });
  } catch (cause) {
    logFailure("research page", cause);
    return undefined;
  }
}
