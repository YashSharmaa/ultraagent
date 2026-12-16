/**
 * The one accounting seam. Every billed try at anything reaches `account` here, from whichever
 * adapter made it, on any route and in any worker, including the tries a caller never sees:
 * a sentinel's first run, a retry, a stream cut off. A cost nobody can work out is recorded
 * as unknown, with the reason, and is never written as zero. A ceiling counts it too.
 */
import { z } from "zod";
import { costs } from "@config/costs";
import { costLimits } from "@config/settings";
import { readAheadWork } from "@core/speed/speculation/kinds";
import {
  countsAgainstCeiling,
  decideSpend,
  spendWindowStart,
} from "@core/telemetry/spend";
import { rootSpanIdOf } from "@core/telemetry/trace";
import { isTelemetryCode, modelCode } from "@core/telemetry/sanitize";
import type { SpendState, SpendTotal } from "@core/telemetry/spend";
import type { PortId, SpendConfig } from "@core/control-plane/types";
import type { CallUsage, Ctl } from "@core/ports/common";
import type { TelemetryFields } from "@core/ports/telemetry";
import type { TelemetryHub } from "./telemetry";
import { BackgroundRows, PartialWrite } from "./telemetry";

/**
 * Whether a call is billed to us, so one that reached its vendor with nothing reported on it is an
 * unknown and never free (cold audit 89): a third party's adapter on the deployment's own key whose
 * vendor bills by use or has no published price yet (`config/costs.ts`, basis "metered" or
 * "unknown"). An adapter with no row there is not known to be free, so it counts too (OV7). A
 * person's own account, a partner paid by commission and our own code are not billed per call. A
 * machine reports what it held on each answer and writes its own unknown when one is lost (HX36),
 * so its port is not guessed at here, or it would count twice.
 */
export function billedToUs(
  port: PortId,
  adapter: string,
  vendorKind: string | undefined
) {
  if (port === "compute" || vendorKind !== "third-party") return false;
  if (!Object.hasOwn(costs.adapters, adapter)) return true;
  const cost = costs.adapters[adapter];
  return (
    cost?.credential === "deployment" &&
    (cost.basis === "metered" || cost.basis === "unknown")
  );
}

export interface CostLedgerRow {
  readonly at: number;
  readonly traceId?: string | undefined;
  readonly subjectRef?: string | undefined;
  readonly market: string;
  readonly port: string;
  readonly adapter: string;
  readonly kind: string;
  readonly model?: string | undefined;
  readonly route?: string | undefined;
  readonly attempt?: string | undefined;
  readonly inputTokens?: number | undefined;
  readonly cachedTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  readonly audioSeconds?: number | undefined;
  readonly calls?: number | undefined;
  readonly costMicros?: number | undefined;
  readonly unknownReason?: string | undefined;
  readonly providerResponseId?: string | undefined;
  /**
   * What the call served, a code from `core/telemetry/work.ts`, and its population, both from the
   * call's trace and never from anyone's words (observability plan 3.3.1, join J2).
   */
  readonly work?: string | undefined;
  readonly population?: string | undefined;
  /** The person, under the usage purpose key. On this row only: never on a span or a point. */
  readonly personRef?: string | undefined;
  /** A machine's CPUs and its memory in GiB, each times the seconds it was held (kind `compute`). */
  readonly cpuSeconds?: number | undefined;
  readonly memoryGbSeconds?: number | undefined;
  /** The prompt registry's version set the call's turn read (design 7). */
  readonly artifactSet?: string | undefined;
  readonly windowStarts: readonly number[];
}

export interface MeterOptions {
  readonly now: () => number;
  readonly telemetry: TelemetryHub;
  /** Where this adapter last went, for a span no one call owns. */
  readonly hostOf?: ((adapter: string) => string | undefined) | undefined;
  readonly pricing: (
    adapter: string
  ) => ((usage: CallUsage) => number | undefined) | undefined;
  readonly write?: ((row: CostLedgerRow) => Promise<void>) | undefined;
  readonly onError: (cause: unknown) => void;
  /**
   * A row that can never be written, set aside so it never holds up the rows behind it (CMC4): one
   * of its codes is one the database's checks refuse, named by its column before the write, or the
   * database refused it for its own data, named by its SQLSTATE. A code of ours, never a value.
   */
  readonly onRefused: (reason: string) => void;
  readonly readSpend?:
    | ((input: {
        readonly subjectRef: string;
        readonly market: string;
        readonly windowStart: number;
      }) => Promise<SpendTotal>)
    | undefined;
  /**
   * The prompt registry's version set a turn pinned (design 7), for a call whose trace does not
   * carry one itself. Left out, a row carries only what its trace says.
   */
  readonly artifactSetOf?:
    | ((turnKey: string | undefined) => string | undefined)
    | undefined;
  /** The ceiling for this person in this market: a closed-beta tester has a day of their own (CBT4). */
  readonly spendConfig: (
    market: string,
    subject: string
  ) => SpendConfig | undefined;
}

interface CallMeterScope {
  readonly port: PortId;
  readonly adapter: string;
  readonly ctl: Ctl;
  /** Said when a call has been priced, so the span around it can show it. */
  readonly onPriced?: ((priced: TelemetryFields) => void) | undefined;
}

export interface Meter {
  account(usage: CallUsage, scope: CallMeterScope): void;
  /** The state a person's spend puts them in, in the market's own window. */
  spendState(market: string, subject: string | undefined): Promise<SpendState>;
  /**
   * What this process has metered today on this person's reads done ahead (SXS2-S1-3): every call
   * whose work is `speculation`, an unknown one at the market's stand-in, so a cap on it never
   * reads one as free. This process's own count since it started, by the day in UTC.
   */
  aheadMicros(market: string, subject: string): number;
  flush(): Promise<void>;
}

/**
 * Spend moves on every call, and an answer can be this stale. One thread at a time overshoots by
 * one call at most. Threads running at once each read the same total, so each can make its own
 * call past the ceiling, and deleting everything takes the total with it, so the same number can
 * start again. Nothing here reserves or locks. Both are stated limits. See decision G34.
 */
const spendCacheMs = 3000;
const maxCachedSpends = 5000;

/**
 * A try that reported no use at all. Such a row is an unknown, and counts against a ceiling at the
 * market's stand-in: a machine that could not say how long it was held is never free (S-COST-3).
 */
function isBilledNothing(usage: CallUsage) {
  return (
    usage.inputTokens === undefined &&
    usage.outputTokens === undefined &&
    usage.audioSeconds === undefined &&
    usage.calls === undefined &&
    usage.cpuSeconds === undefined &&
    usage.memoryGbSeconds === undefined
  );
}

/** Whether `cost_daily` can file an instant under a day of its own, `YYYY-MM-DD` (its day check). */
function hasDay(at: number) {
  const date = new Date(at);
  return (
    !Number.isNaN(date.getTime()) &&
    /^\d{4}-\d{2}-\d{2}T/u.test(date.toISOString())
  );
}

/**
 * The column of a cost row whose code `cost_daily` or `cost_ledger` would refuse, or nothing (CMC5).
 * `cost_daily` holds its market, port, adapter, kind, model, route and attempt to the code pattern,
 * and `cost_ledger` its model and an unknown cost's reason, each as `isTelemetryCode` does (the same
 * pattern, held to the database's own on real SQL by `tests/observability/cost-meter.test.ts`), and
 * its day comes from `at`. The rest are closed or checked where they are written (`recordCost`).
 */
function refusedColumnOf(row: CostLedgerRow) {
  const codes = {
    market: row.market,
    port: row.port,
    adapter: row.adapter,
    kind: row.kind,
    // As the ledger holds it, a slash read as a colon (BM6).
    model: row.model === undefined ? undefined : modelCode(row.model),
    route: row.route,
    attempt: row.attempt,
    unknownReason: row.costMicros === undefined ? row.unknownReason : undefined,
  };
  for (const [column, value] of Object.entries(codes)) {
    if (value !== undefined && !isTelemetryCode(value)) return column;
  }
  return hasDay(row.at) ? undefined : "at";
}

/**
 * A failure that is the database refusing a row for its own data, as it will on every try: a
 * SQLSTATE of class 22, a data exception (a number past its column, a figure that is no integer),
 * or 23, a constraint the row breaks (a check, a null). A lost connection (08), a serialization
 * failure (40) or a server going down (57) is none of these, and a later try mends it.
 */
const ownDataRefusalSchema = z.looseObject({
  code: z.string().regex(/^2[23][0-9A-Z]{3}$/u),
});

/** A failure that carries another beneath it: drizzle hands on the driver's error so. */
const wrappedFailureSchema = z.looseObject({ cause: z.unknown() });

/** The SQLSTATE with which the database refused a row for its own data, or nothing. */
function refusalOf(cause: unknown) {
  let current = cause;
  // The error and the causes beneath it: drizzle wraps the driver's error once.
  for (let depth = 0; depth < 4; depth += 1) {
    const refused = ownDataRefusalSchema.safeParse(current);
    if (refused.success) return refused.data.code;
    const wrapped = wrappedFailureSchema.safeParse(current);
    if (!wrapped.success) return undefined;
    current = wrapped.data.cause;
  }
  return undefined;
}

export function createMeter(options: MeterOptions): Meter {
  const { now, telemetry } = options;
  const rows = new BackgroundRows<CostLedgerRow>(
    async (batch) => {
      /* oxlint-disable eslint/no-await-in-loop -- Each row updates a window, in order. */
      for (const [index, row] of batch.entries()) {
        // A row the database's checks would refuse never reaches it (CMC5). Waiting for a next try,
        // it would stand first in every try after, and no row behind it would be written (CMC1).
        const refusedColumn = refusedColumnOf(row);
        if (refusedColumn !== undefined) {
          options.onRefused(refusedColumn);
          continue;
        }
        try {
          await options.write?.(row);
        } catch (cause) {
          // Refused for its own data, it is refused on every try: set aside and counted (CMC4).
          const refusal = refusalOf(cause);
          if (refusal !== undefined) {
            options.onRefused(refusal);
            continue;
          }
          // The rows before this one are written or set aside: only this one and those after it
          // try again.
          throw new PartialWrite(batch.slice(index), cause);
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
    },
    options.onError,
    undefined,
    // A cost row the buffer had to let go is counted, never lost in silence (J2, AL14).
    (count) => {
      telemetry.metric("telemetry.dropped", count, { type: "cost_row" });
    }
  );
  const cached = new Map<
    string,
    { readonly at: number; readonly total: SpendTotal }
  >();
  /** Each person's reads done ahead today, in micros, by market and person (SXS2-S1-3). */
  const ahead = new Map<string, { readonly day: number; micros: number }>();

  const noteAhead = (
    market: string,
    subject: string,
    at: number,
    micros: number
  ) => {
    const key = `${market}\n${subject}`;
    const day = spendWindowStart(at, "day");
    const entry = ahead.get(key);
    if (entry?.day === day) {
      entry.micros += micros;
      return;
    }
    if (ahead.size >= maxCachedSpends) ahead.clear();
    ahead.set(key, { day, micros });
  };

  const costOf = (usage: CallUsage, adapter: string) => {
    if (usage.state === "abandoned") {
      return { unknownReason: usage.reason ?? "abandoned" };
    }
    if (usage.costMicros !== undefined) return { costMicros: usage.costMicros };
    if (isBilledNothing(usage)) return { unknownReason: "usage_not_reported" };
    const price = options.pricing(adapter)?.(usage);
    return price === undefined
      ? { unknownReason: "unpriced" }
      : { costMicros: price };
  };

  const noteSpend = (
    subject: string | undefined,
    market: string,
    knownMicros: number,
    unknownCalls: number
  ) => {
    if (!subject) return;
    const key = `${market}\n${subject}`;
    const entry = cached.get(key);
    if (entry) {
      cached.set(key, {
        at: entry.at,
        total: {
          knownMicros: entry.total.knownMicros + knownMicros,
          unknownCalls: entry.total.unknownCalls + unknownCalls,
        },
      });
    }
  };

  return {
    account(usage, scope) {
      const { adapter, port, ctl } = scope;
      const at = usage.endedAt ?? now();
      const { costMicros, unknownReason } = costOf(usage, adapter);
      // A call that served something its trace does not say, such as a summary (CS2), says so.
      const work = usage.work ?? ctl.trace?.work;
      // A read done ahead's first try is `speculative`, made before anyone asked; a retry of one
      // stays a retry (SXS2-S1-2). So what reads ahead cost is the ledger's rows with this code.
      const attempt =
        work === readAheadWork &&
        (usage.attempt === undefined || usage.attempt === "first")
          ? "speculative"
          : usage.attempt;
      // The version set of the prompt registry the call's turn read (design 7).
      const artifactSet =
        ctl.trace?.artifactSet ?? options.artifactSetOf?.(ctl.trace?.turnKey);
      // A model's id as telemetry holds it, a slash read as a colon (decision BM6).
      const model =
        usage.model === undefined ? undefined : modelCode(usage.model);
      const labels = {
        market: ctl.market,
        adapter,
        model,
        // A model route, all a cost point's list holds (`callLabels`): an app call's price class
        // stays on its row, where on its point it was off the list and counted a canary (CMC6).
        route: usage.kind === "model" ? usage.route : undefined,
      };
      rows.add([
        {
          at,
          traceId: ctl.trace?.traceId,
          subjectRef: ctl.correlationHash,
          market: ctl.market,
          port,
          adapter,
          kind: usage.kind,
          model: usage.model,
          route: usage.route,
          attempt,
          inputTokens: usage.inputTokens,
          cachedTokens: usage.cachedInputTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          outputTokens: usage.outputTokens,
          reasoningTokens: usage.reasoningTokens,
          audioSeconds: usage.audioSeconds,
          calls: usage.calls,
          costMicros,
          unknownReason,
          providerResponseId: usage.providerResponseId,
          work,
          population: ctl.trace?.population,
          personRef: ctl.trace?.personRef,
          cpuSeconds: usage.cpuSeconds,
          memoryGbSeconds: usage.memoryGbSeconds,
          artifactSet,
          windowStarts: [
            spendWindowStart(at, "day"),
            spendWindowStart(at, "month"),
          ],
        },
      ]);
      noteSpend(
        ctl.correlationHash,
        ctl.market,
        costMicros ?? 0,
        costMicros === undefined && countsAgainstCeiling(unknownReason) ? 1 : 0
      );
      if (work === readAheadWork && ctl.correlationHash !== undefined) {
        noteAhead(
          ctl.market,
          ctl.correlationHash,
          at,
          costMicros ??
            options.spendConfig(ctl.market, ctl.correlationHash)
              ?.unknownCallMicros ??
            costLimits.unknownCallMicros
        );
      }
      if (costMicros === undefined) {
        telemetry.metric("cost.unknown_count", 1, labels);
      } else {
        telemetry.metric("cost.spend_micros", costMicros, labels);
      }
      for (const [kind, tokens] of [
        ["input", usage.inputTokens],
        ["cached", usage.cachedInputTokens],
        ["output", usage.outputTokens],
        ["reasoning", usage.reasoningTokens],
      ] as const) {
        if (tokens !== undefined) {
          telemetry.metric("model.tokens", tokens, { ...labels, kind });
        }
      }
      if (usage.inputTokens && usage.cachedInputTokens !== undefined) {
        telemetry.metric(
          "model.cache_hit_ratio",
          usage.cachedInputTokens / usage.inputTokens,
          labels
        );
      }
      // The one catch for a task misread as chat, counted where every try is (SENTINEL-RECALL).
      if (usage.attempt === "sentinel" && usage.sentinel === "work") {
        telemetry.metric("model.sentinel", 1, {
          market: ctl.market,
          route: usage.route,
          population: ctl.trace?.population,
        });
      }
      // HEDGE (decision SS3): every copy a route started, and how it ended once both tries ran, so
      // the copy rate, the win rate and the share where both hung are counts, and the copies' cost
      // is the ledger's rows with this attempt code. A copy a vendor refused unbilled has no row.
      if (usage.kind === "model" && usage.attempt === "hedge") {
        const hedged = {
          market: ctl.market,
          route: usage.route,
          population: ctl.trace?.population,
        };
        telemetry.metric("model.hedge", 1, { ...hedged, outcome: "fired" });
        if (usage.hedge !== undefined) {
          telemetry.metric("model.hedge", 1, {
            ...hedged,
            outcome: usage.hedge,
          });
        }
      }
      // Each try's time to the vendor's headers, which a route's hedge delay is set from: its
      // healthy p99 (F7). A try that never had headers has none, and is what the hedge is for.
      if (
        usage.kind === "model" &&
        usage.responseStartAt !== undefined &&
        usage.startedAt !== undefined
      ) {
        telemetry.metric(
          "model.headers_ms",
          Math.max(0, usage.responseStartAt - usage.startedAt),
          {
            market: ctl.market,
            route: usage.route,
            adapter,
            population: ctl.trace?.population,
          }
        );
      }
      const priced = {
        cost_unknown: costMicros === undefined ? true : undefined,
        cost_micros: costMicros,
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cached_tokens: usage.cachedInputTokens,
      };
      scope.onPriced?.(priced);
      if (usage.kind === "model" && ctl.trace) {
        const startedAt = usage.startedAt ?? at;
        telemetry.span({
          traceId: ctl.trace.traceId,
          parentSpanId:
            ctl.trace.parentSpanId ?? rootSpanIdOf(ctl.trace.traceId),
          name: "model.call",
          startedAt,
          durationMs: at - startedAt,
          outcome: usage.state === "finished" ? "ok" : "failed",
          errorTag: usage.state === "finished" ? undefined : usage.reason,
          attributes: {
            ...priced,
            market: ctl.market,
            port,
            adapter,
            host: options.hostOf?.(adapter),
            model,
            route: usage.route,
            // What it served and for which group, never who: `personRef` stays on the cost row.
            work,
            population: ctl.trace.population,
            artifact_set: artifactSet,
            turn_key: ctl.trace.turnKey,
            tool_call_id: ctl.trace.toolCallId,
            stage: attempt,
            reasoning_tokens: usage.reasoningTokens,
            // What it carried besides the conversation, and which tool list (CX-COUNT, CS5).
            cache_write_tokens: usage.cacheWriteTokens,
            fixed_tokens: usage.fixedTokens,
            unsent_tool_tokens: usage.unsentToolTokens,
            tools_fingerprint: usage.toolsFingerprint,
            finish_reason: usage.finishReason,
            provider_response_id: usage.providerResponseId,
            ttft_ms:
              usage.firstOutputAt === undefined
                ? undefined
                : usage.firstOutputAt - startedAt,
          },
        });
      }
    },

    async spendState(market, subject) {
      if (!subject) return "ok";
      const config = options.spendConfig(market, subject);
      if (!config) return "ok";
      if (!options.readSpend) return "ok";
      const windowStart = spendWindowStart(now(), config.window);
      const key = `${market}\n${subject}`;
      const entry = cached.get(key);
      const fresh =
        entry && now() - entry.at < spendCacheMs ? entry.total : undefined;
      if (fresh) return decideSpend(fresh, config);
      try {
        // What this process has written is on its way, so the read waits for that first.
        await rows.flush();
        const total = await options.readSpend({
          subjectRef: subject,
          market,
          windowStart,
        });
        if (cached.size >= maxCachedSpends) cached.clear();
        cached.set(key, { at: now(), total });
        return decideSpend(total, config);
      } catch (cause) {
        options.onError(cause);
        // Nobody can say how far along they are, so nothing expensive runs on the guess.
        return "degrade";
      }
    },

    aheadMicros(market, subject) {
      const entry = ahead.get(`${market}\n${subject}`);
      return entry?.day === spendWindowStart(now(), "day") ? entry.micros : 0;
    },

    flush: () => rows.flush(),
  };
}
