/**
 * The fine-print check on the real stack (wave 3d, U; decisions FP1 to FP6): for a product or
 * checkout page a worker or the browser just read, the store's own shipping, returns and fees
 * pages it links are read through the market's page-read chain (guarded, rate limited per site,
 * cached, no cookies), compared in `core/commerce/fine-print.ts`, and what code cannot settle is
 * asked of the decision layer on the judge's chain. Nothing here can approve anything: it only
 * flags, and a late or failed read or answer is unverified. The result is kept as `fine_print`
 * evidence for the judge and the message to the person, and handed to the model as a note.
 */
import type { SessionContext } from "eve/context";
import { createHash } from "node:crypto";
import {
  checkFinePrint,
  finePrintInput,
  finePrintNote,
  linkSourceOf,
  policyLinksOf,
  storePageOf,
} from "@core/commerce/fine-print";
import type { FinePrintResult } from "@core/commerce/fine-print";
import { evidenceIdOf } from "@core/orchestration/report";
import type { PageLink } from "@core/ports/page-read";
import { isSameSiteHop } from "@core/research/read-set";
import { scanForCards } from "@core/safety/card-guard";
import { asUntrustedData } from "@core/safety/untrusted";
import {
  boundaryOn,
  heldWordsOf,
  notScreenedNote,
  screenedPart,
  screenedRead,
  screenHeld,
} from "../../messaging/screen";
import { modelWords } from "@core/content-screen/outside";
import { notePageRead } from "../../messaging/taint";
import { logFailure, traceMetric } from "../../messaging/trace";
import { taskWorkerIdentity } from "../../orchestration/identity";
import { recordEvidence } from "../../orchestration/worker";
import { turnPrompts } from "../../registry/turn";
import { turnStack } from "../../turn-stack";

type ToolContext = Pick<SessionContext, "session"> & {
  readonly callId?: string | undefined;
};

/** The whole check, at most, in a background job, and in a turn someone is waiting on. */
const workerCheckMs = 6000;
const turnCheckMs = 3500;
/** The most the one decision call takes. */
const askMs = 3000;
const policyChars = 24_000;

interface ReadPage {
  readonly url: string;
  readonly text: string;
  /** The page's own links, when the reader saw its markup. Read again without cookies if not. */
  readonly links?: readonly PageLink[] | undefined;
  /**
   * The page's own verdict where a word of it no screen read (its view's `unscreened`): the judge
   * is told, as for a policy page the screen could not read (cold10-1, SCV-PV15).
   */
  readonly screen?: "unscreened" | undefined;
}

export interface FinePrintRun {
  readonly result: FinePrintResult;
  /** What the model is told, with the evidence id of each policy page it may cite. */
  readonly note: ReturnType<typeof finePrintNote> & {
    /** The screen's note, first, where it could not read a policy page (SCZ7). */
    readonly screen?: string | undefined;
    readonly pages: readonly {
      readonly evidence_id?: string | undefined;
      readonly name: string;
    }[];
  };
}

/** A redirect off the store's own site is not followed: the check reads the store's pages only. */
function mayFollow(from: string, to: string) {
  return isSameSiteHop(from, to);
}

function plain(text: string) {
  return scanForCards(asUntrustedData(text)).scrubbed;
}

/**
 * Check one page the person might buy from. Undefined for a page that is not one, or that links
 * no policy page: then there is nothing to compare, and nothing is said.
 */
export async function checkStorePage(
  context: ToolContext,
  page: ReadPage,
  signal?: AbortSignal
): Promise<FinePrintRun | undefined> {
  const kind = storePageOf(page.url, page.text);
  if (kind === undefined) return undefined;
  const { auth } = context.session;
  const worker = taskWorkerIdentity(auth);
  const budget = AbortSignal.any([
    ...(signal ? [signal] : []),
    AbortSignal.timeout(worker ? workerCheckMs : turnCheckMs),
  ]);
  try {
    const { stack, ctl, routing } = await turnStack(context);
    let links = page.links;
    if (links === undefined) {
      const source = linkSourceOf(page.url, kind);
      links =
        source === undefined
          ? []
          : ((
              await stack.pageRead
                .read({ url: source, mayFollow }, ctl(budget))
                .catch(() => undefined)
            )?.links ?? []);
    }
    const policies = policyLinksOf(page.url, links);
    if (policies.length === 0) {
      traceMetric("commerce.fine_print", 1, {
        market: routing.market,
        outcome: "none",
        kind,
      });
      return undefined;
    }
    const pageIds = new Map<string, string | undefined>();
    // The store's policy pages through the screen before the judge, the evidence or the model read
    // them (G05, SCV5): one read of each page's title and words, a held part handed on as the
    // notice, and the kept evidence notice first, so `heldByScreen` reads it held.
    const screens = await boundaryOn(context, "browser");
    // The pages the judge is asked about that the screen could not read: the store page itself
    // where its view was unread (SCV-PV15), and each policy page the screen could not read (SCW3).
    const unscreened = new Set<string>(
      page.screen === "unscreened" ? [page.url] : []
    );
    const result = await checkFinePrint(
      { pageUrl: page.url, pageText: page.text, page: kind, links: policies },
      {
        read: async (url) => {
          const read = await stack.pageRead.read(
            { url, mayFollow },
            ctl(budget)
          );
          const raw = plain(read.text).slice(0, policyChars);
          const rawTitle =
            read.title === undefined ? undefined : plain(read.title);
          // Whatever it says, it is in this session now, as any page read is.
          await notePageRead(auth, url, [read.url, rawTitle, raw].join("\n"));
          const words = [rawTitle, raw].filter(Boolean).join("\n");
          const screened = screens
            ? await screenedRead(context, words, "web_page")
            : undefined;
          // Held, the title and the words are what the screen handed on, as one text.
          const held =
            screened !== undefined && screenHeld(screened)
              ? screened
              : undefined;
          // Words the screen could not read go to the judge openly marked as such (WGD3, SCW3).
          if (screened?.status === "unscreened") unscreened.add(url);
          const title = held
            ? undefined
            : screened === undefined
              ? read.title
              : rawTitle;
          const text = held ? held.text : raw;
          pageIds.set(
            url,
            await recordEvidence(context, {
              id: evidenceIdOf(
                `${context.callId ?? page.url}|fine-print|${url}`
              ),
              kind: "page",
              source: "fine_print",
              url: read.url,
              // As a model is handed it (SCZ7): notice first where held, `notScreenedNote` first
              // where the screen could not read it, and as read where it passed or did not run.
              text: held
                ? heldWordsOf(held)
                : screened === undefined
                  ? words
                  : modelWords(screenedPart(screened, words, "web_page")),
            })
          );
          return { ...read, title, text };
        },
        prompts: () =>
          turnPrompts({ turnKey: routing.turnKey, market: routing.market }),
        ask: async (questions, promptCacheKey, prompts) => {
          const call = ctl(
            AbortSignal.any([budget, AbortSignal.timeout(askMs)])
          );
          const answered = await stack.llm.decide(
            {
              route: "judge",
              family: "judge",
              // `system/not-screened` is `notScreenedNote`'s words as a safety seed, which the
              // golden test holds equal to it (registry batch 2).
              input:
                unscreened.size > 0
                  ? [
                      ...finePrintInput(prompts),
                      {
                        role: "system",
                        content: [
                          {
                            type: "text",
                            text: prompts.text("system/not-screened"),
                          },
                        ],
                      },
                    ]
                  : finePrintInput(prompts),
              questions,
              oneJudgment: questions,
              promptCacheKey,
              // A worker's money was put aside before it started; a turn's is its own.
              alreadyPaidFor: worker ? true : undefined,
            },
            call
          );
          return answered.answers;
        },
      }
    );
    if (result === undefined) return undefined;
    // A page the screen could not read, the store page or a policy page, is said in the result
    // kept for the judge and the message to the person, and in the note the worker is handed, as
    // WGD3 means (SCZ7, SCV-PV15).
    const screen = unscreened.size > 0 ? notScreenedNote : undefined;
    const kept = screen === undefined ? result : { screen, ...result };
    const text = JSON.stringify(kept);
    await recordEvidence(context, {
      id: `fine-${createHash("sha256").update(text).digest("hex").slice(0, 24)}`,
      kind: "fine_print",
      source: "fine_print",
      url: page.url,
      text,
    });
    const outcome = result.flags.some(({ verdict }) => verdict === "conflict")
      ? "conflict"
      : result.refused !== undefined
        ? "refused"
        : result.flags.length > 0
          ? "unverified"
          : "consistent";
    traceMetric("commerce.fine_print", 1, {
      market: routing.market,
      outcome,
      kind,
    });
    const note = {
      ...finePrintNote(result),
      pages: result.read.map(({ url, name }) => ({
        evidence_id: pageIds.get(url),
        name,
      })),
    };
    // The screen's note first, where it could not read a policy page, as `modelWords` puts it.
    return {
      result: kept,
      note: screen === undefined ? note : { screen, ...note },
    };
  } catch (cause) {
    // The check only ever adds a flag. Failing, it says nothing, and the judge still reads the page.
    logFailure("fine print", cause);
    return undefined;
  }
}
