/**
 * What OpenRouter says each call cost, against this adapter's own price (decision ORA4). Every
 * answer carries `usage.cost`, in credits, which are dollars. The ledger takes that figure where
 * one came, since it is what the account was charged, and each call where it differs from the list
 * price is counted, so a table that has gone stale shows. Numbers only: the answer's generation id
 * and what it cost, and never anything a person said.
 *
 * It also reads the routing metadata every request asks for (decision LS8): which provider served
 * the call, by OpenRouter's name for it, and how many attempts it took. Each answer is counted by
 * provider, against the model's pin, and as failed over when it took more than one attempt.
 */
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import type { CallUsage } from "@core/ports/common";
import { openrouterModelPrice, roundedUp } from "./prices";
import { providerSlugOf } from "./routing";

const reportedSchema = z.looseObject({
  id: z.string().min(1),
  usage: z.looseObject({ cost: z.number().nonnegative() }),
});

/** The routing metadata an answer carries when asked: the endpoint chosen and the attempts. */
const metadataSchema = z.looseObject({
  openrouter_metadata: z.looseObject({
    attempt: z.number().int().nonnegative().optional(),
    attempts: z.array(z.unknown()).optional(),
    endpoints: z
      .looseObject({
        available: z
          .array(
            z.looseObject({
              provider: z.string().optional(),
              selected: z.boolean().optional(),
            })
          )
          .optional(),
      })
      .optional(),
  }),
});

/** Which providers served the calls, against each call's pin (decision LS8). Counts only. */
export interface RoutingChecks {
  /** Answers that carried routing metadata. */
  readonly answered: number;
  /** By OpenRouter's name for the provider, for a name on the routing table's list. */
  readonly servedBy: Readonly<Record<string, number>>;
  /** Served by a provider outside the call's pin: should never happen. */
  readonly outsidePin: number;
  /** The metadata named no provider, or one not on the list, so the pin could not be checked. */
  readonly unnamed: number;
  /** Took more than one attempt: OpenRouter moved the call on from an endpoint that failed. */
  readonly failedOver: number;
}

/** Answers held for their call's usage report. A call that never reports one is let go. */
const heldAnswers = 64;

/** Two prices this close are the same price, after each side's rounding. */
const toleranceMicros = 2;
const toleranceShare = 0.01;

/** How the costs OpenRouter reported compared with the list, call by call. */
export interface PriceChecks {
  readonly compared: number;
  readonly matched: number;
  /** It charged more than the list: a regional endpoint, a dearer host, or a stale table. */
  readonly above: number;
  /** It charged less: a cheaper host than the one the list names. */
  readonly below: number;
}

export class Charges {
  readonly #reported = new Map<string, number>();
  #checks: PriceChecks = { compared: 0, matched: 0, above: 0, below: 0 };
  #routing: RoutingChecks = {
    answered: 0,
    servedBy: {},
    outsidePin: 0,
    unnamed: 0,
    failedOver: 0,
  };

  /**
   * A raw answer or stream chunk. Only one that carries a cost is kept, and only the provider's
   * name and the attempt count are read from one that carries routing metadata.
   */
  note(value: JsonValue, pinned: readonly string[] = []) {
    this.#noteRouting(value, pinned);
    const parsed = reportedSchema.safeParse(value);
    if (!parsed.success) return;
    const { id, usage } = parsed.data;
    this.#reported.delete(id);
    this.#reported.set(id, roundedUp(usage.cost * 1_000_000));
    for (const oldest of this.#reported.keys()) {
      if (this.#reported.size <= heldAnswers) break;
      this.#reported.delete(oldest);
    }
  }

  /**
   * The same bytes, read as they pass for the cost a stream's last chunk carries. Each chunk is
   * read before it goes on, so the cost is known before the SDK, further down, reports the call's
   * usage. Only a line that names a cost is parsed, and only its id and cost are kept.
   */
  watch(
    body: ReadableStream<Uint8Array>,
    pinned: readonly string[] = []
  ): ReadableStream<Uint8Array> {
    const decoder = new TextDecoder();
    let pending = "";
    const read = (text: string) => {
      pending += text;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (
          !line.startsWith("data:") ||
          !(line.includes('"cost"') || line.includes('"openrouter_metadata"'))
        ) {
          continue;
        }
        try {
          const parsed = jsonValueSchema.safeParse(
            JSON.parse(line.slice("data:".length))
          );
          if (parsed.success) this.note(parsed.data, pinned);
        } catch {
          // Not JSON, so it says no cost.
        }
      }
    };
    return body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          read(decoder.decode(chunk, { stream: true }));
          controller.enqueue(chunk);
        },
        flush() {
          read(`${decoder.decode()}\n`);
        },
      })
    );
  }

  /** The usage the ledger gets: what OpenRouter charged, where it said. */
  settle(usage: CallUsage): CallUsage {
    const id = usage.providerResponseId;
    if (usage.state !== "finished" || id === undefined) return usage;
    const reported = this.#reported.get(id);
    if (reported === undefined) return usage;
    this.#reported.delete(id);
    const ours = openrouterModelPrice(usage);
    if (ours !== undefined) this.#count(ours, reported);
    // A zero for a call that used tokens is not believed: the list price stands.
    return reported === 0 && ours !== undefined && ours > 0
      ? usage
      : { ...usage, costMicros: reported };
  }

  checks(): PriceChecks {
    return this.#checks;
  }

  routing(): RoutingChecks {
    return this.#routing;
  }

  #noteRouting(value: JsonValue, pinned: readonly string[]) {
    const parsed = metadataSchema.safeParse(value);
    if (!parsed.success) return;
    const metadata = parsed.data.openrouter_metadata;
    const chosen = metadata.endpoints?.available?.find(
      (endpoint) => endpoint.selected === true
    )?.provider;
    const slug = chosen === undefined ? undefined : providerSlugOf(chosen);
    const before = this.#routing;
    const attempts = Math.max(
      metadata.attempt ?? 1,
      metadata.attempts?.length ?? 1
    );
    this.#routing = {
      answered: before.answered + 1,
      servedBy:
        slug === undefined || chosen === undefined
          ? before.servedBy
          : {
              ...before.servedBy,
              [chosen]: (before.servedBy[chosen] ?? 0) + 1,
            },
      outsidePin:
        before.outsidePin +
        (slug !== undefined && pinned.length > 0 && !pinned.includes(slug)
          ? 1
          : 0),
      unnamed: before.unnamed + (slug === undefined ? 1 : 0),
      failedOver: before.failedOver + (attempts > 1 ? 1 : 0),
    };
  }

  #count(ours: number, reported: number) {
    const gap = reported - ours;
    const same =
      Math.abs(gap) <= Math.max(toleranceMicros, ours * toleranceShare);
    const { compared, matched, above, below } = this.#checks;
    this.#checks = {
      compared: compared + 1,
      matched: matched + (same ? 1 : 0),
      above: above + (!same && gap > 0 ? 1 : 0),
      below: below + (!same && gap < 0 ? 1 : 0),
    };
  }
}
