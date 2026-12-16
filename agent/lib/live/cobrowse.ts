/**
 * Co-browsing in the person's own session (N21, master plan 4.3 8G): they sign in themselves in the
 * live view, and the agent goes on one step at a time under a cap held here in code, whatever a
 * model asks for: one page action every 10 seconds at most, and 30 pages a session
 * (`cobrowsePace`). Every send, connect or message waits for their yes on its exact words, and goes
 * once. It runs nowhere yet: no market turns `linkedinCobrowse` on, FD1 leaves it off for the
 * founders, LinkedIn's own hosts are blocked for the browser by the site table, and the worker's
 * tools take this pacer only once the founders confirm N21 (decision IV12). Until then it is held
 * to its cap on a fixture page (`pnpm test:e2e-work`, the co-browse scenario).
 */
import { cobrowsePace, cobrowseStep } from "@core/ports/browser-live";
import type { CobrowseAction, CobrowseState } from "@core/ports/browser-live";

/** The session has had its pages: it ends, and the person goes on by themselves. */
export class CobrowseOverError extends Error {
  constructor(pages: number) {
    super(`This co-browse session has had its ${String(pages)} pages.`);
    this.name = "CobrowseOverError";
  }
}

function sleep(ms: number, signal: AbortSignal | undefined) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("Stopped."));
      },
      { once: true }
    );
  });
}

/** One session's pace. Each action waits its turn; the first goes at once. */
export class CobrowsePacer {
  #state: CobrowseState = { lastActionAt: undefined, pages: 0 };
  readonly #now: () => number;
  readonly #wait: (
    ms: number,
    signal: AbortSignal | undefined
  ) => Promise<void>;

  constructor(
    now: () => number = () => Date.now(),
    wait: (ms: number, signal: AbortSignal | undefined) => Promise<void> = sleep
  ) {
    this.#now = now;
    this.#wait = wait;
  }

  get pages() {
    return this.#state.pages;
  }

  /** Waits until this action may go, then counts it. Past the session's pages it refuses. */
  async step(action: CobrowseAction, signal?: AbortSignal) {
    let waited = 0;
    /* oxlint-disable eslint/no-await-in-loop -- It waits, then asks again, until its turn. */
    for (;;) {
      const verdict = cobrowseStep(this.#state, action, this.#now());
      if (verdict.outcome === "go") {
        this.#state = verdict.next;
        return { waitedMs: waited };
      }
      if (verdict.outcome === "over")
        throw new CobrowseOverError(cobrowsePace.maxPages);
      waited += verdict.waitMs;
      await this.#wait(verdict.waitMs, signal);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }
}

/**
 * A send, a connect or a message in their session: shown to them in its exact words, and pressed
 * only on their yes, once, in its own paced step. A no, or no answer, presses nothing.
 */
export async function cobrowseCommit<T>(input: {
  readonly pacer: CobrowsePacer;
  readonly words: string;
  readonly ask: (words: string) => Promise<boolean>;
  readonly press: () => Promise<T>;
  readonly signal?: AbortSignal | undefined;
}): Promise<
  { readonly sent: true; readonly result: T } | { readonly sent: false }
> {
  const yes = await input.ask(input.words).catch(() => false);
  if (!yes) return { sent: false };
  await input.pacer.step("act", input.signal);
  return { sent: true, result: await input.press() };
}

/** Why co-browse may not run in a market: it is off unless it turns `linkedinCobrowse` on (N21). */
export function cobrowseRefusal(features: Readonly<Record<string, boolean>>) {
  return features.linkedinCobrowse === true
    ? undefined
    : "Co-browsing is off here (N21).";
}
