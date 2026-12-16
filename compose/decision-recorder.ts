import type { DecisionRow } from "@core/control-plane/types";

/** Where decision rows go. The database in production, memory in tests. */
export type DecisionSink = (rows: readonly DecisionRow[]) => Promise<void>;

const maxBufferedRows = 1000;

/**
 * Records decisions without slowing or failing the call that made them. A failed
 * write stays buffered for the next attempt, up to a bound, so an audit outage
 * cannot grow memory or take down a user's turn.
 */
export class DecisionRecorder {
  readonly #sink: DecisionSink;
  readonly #onError: (cause: unknown) => void;
  #buffer: DecisionRow[] = [];
  #draining: Promise<void> | undefined;

  constructor(sink: DecisionSink, onError: (cause: unknown) => void) {
    this.#sink = sink;
    this.#onError = onError;
  }

  record(rows: readonly DecisionRow[]) {
    if (rows.length === 0) return;
    this.#buffer.push(...rows);
    if (this.#buffer.length > maxBufferedRows) {
      this.#buffer = this.#buffer.slice(-maxBufferedRows);
    }
    void this.flush();
  }

  /** Wait until everything recorded so far has been offered to the sink. */
  flush(): Promise<void> {
    this.#draining ??= this.#drain().finally(() => {
      this.#draining = undefined;
    });
    return this.#draining;
  }

  async #drain(): Promise<void> {
    // Drain in batches until a write fails or nothing is left.
    /* oxlint-disable eslint/no-await-in-loop -- Audit rows must reach the sink in order, one batch at a time. */
    while (this.#buffer.length > 0) {
      const batch = this.#buffer;
      this.#buffer = [];
      try {
        await this.#sink(batch);
      } catch (error) {
        this.#buffer = [...batch, ...this.#buffer].slice(-maxBufferedRows);
        this.#onError(error);
        return;
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }
}
