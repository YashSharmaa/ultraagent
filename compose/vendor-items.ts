/**
 * Clearing what we made at a vendor that keeps it (round 3d, decisions DVC1 to DVC3): the sink each
 * adapter records into, the job that deletes each recorded item at the vendor by its own id and
 * reads it back, and the report `pnpm ctl vendor-items` and the doctor read.
 *
 * The record is the only list it works from. The founders use the same ElevenLabs account for
 * their own work, so nothing in it is ever listed, read but by our own id, or deleted but by one.
 */
import { z } from "zod";
import { vendorItems } from "@config/settings";
import { elevenlabsSoundDefinition } from "@adapters/sound/elevenlabs/definition";
import { createElevenlabsSoundForgetter } from "@adapters/sound/elevenlabs/forget";
import { elevenlabsVoiceDefinition } from "@adapters/voice/elevenlabs/definition";
import { createElevenlabsVoiceForgetter } from "@adapters/voice/elevenlabs/forget";
import type {
  ForgetOutcome,
  MadeAtVendor,
  VendorItemForgetter,
  VendorItemSink,
} from "@core/ports/vendor-items";
import {
  clearingOf,
  clearingReport,
  overdueProblem,
} from "@core/vendor-items/clearing";
import type {
  ByHandKind,
  ClearingLimits,
  ClearingReport,
} from "@core/vendor-items/clearing";
import { vendorItemQueries } from "@db/services/vendor-items";
import type { DueVendorItem } from "@db/services/vendor-items";

export { vendorItemQueries };

/** What the job reads and writes, bound to a database (`vendorItemQueries`). */
export type VendorItemQueries = ReturnType<typeof vendorItemQueries>;

const byHandSchema = z.strictObject({
  digestAtCount: z.number().int().positive(),
  digestAtDays: z.number().int().positive(),
});

const limitsSchema = z.strictObject({
  settleMs: z.number().int().positive(),
  absentAfterMs: z.number().int().positive(),
  batch: z.number().int().positive(),
  retryBaseMs: z.number().int().positive(),
  retryMostMs: z.number().int().positive(),
  keepClearedMs: z.number().int().positive(),
  byHand: byHandSchema,
});

/**
 * `vendorItems` from `config/settings.ts`, checked, or nothing if it does not parse. With nothing
 * to pace it by, the job refuses to run, which the report and the doctor then say.
 */
export function clearingLimitsOfSettings(): ClearingLimits | undefined {
  const parsed = limitsSchema.safeParse(vendorItems);
  if (!parsed.success) return undefined;
  const { byHand: _byHand, ...limits } = parsed.data;
  return limits;
}

/**
 * The sink adapters record into. A write runs on its own, so the call that made the item never
 * waits on it or fails by it; a write that fails is reported by kind and never by id. `settled`
 * waits for every write so far, for a run that closes its database after.
 */
export function vendorItemSink(input: {
  readonly record: VendorItemQueries["record"];
  readonly onError: (item: Pick<MadeAtVendor, "vendor" | "kind">) => void;
}): VendorItemSink & { settled(): Promise<void> } {
  const pending = new Set<Promise<void>>();
  return {
    made(item) {
      const write = input
        .record(item)
        .catch(() => {
          input.onError({ vendor: item.vendor, kind: item.kind });
        })
        .finally(() => {
          pending.delete(write);
        });
      pending.add(write);
    },
    async settled() {
      await Promise.all(pending);
    },
  };
}

/** One adapter's declared variables, and nothing else, as compose hands every adapter. */
function declaredEnv(
  definition: {
    readonly requiredEnv: readonly string[];
    readonly optionalEnv: readonly string[];
  },
  readEnv: (name: string) => string | undefined
) {
  const env: Record<string, string> = {};
  for (const name of [...definition.requiredEnv, ...definition.optionalEnv]) {
    const value = readEnv(name);
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** The deleting side of each ElevenLabs adapter, on its own declared variables. */
export function elevenlabsForgetters(input: {
  readonly readEnv: (name: string) => string | undefined;
  readonly fetch: typeof fetch;
  readonly now: () => number;
}): readonly VendorItemForgetter[] {
  const depsFor = (env: Record<string, string>) => ({
    env,
    fetch: input.fetch,
    now: input.now,
    routeFor: () => ({ model: "unused" }),
  });
  return [
    createElevenlabsVoiceForgetter(
      depsFor(declaredEnv(elevenlabsVoiceDefinition, input.readEnv))
    ),
    createElevenlabsSoundForgetter(
      depsFor(declaredEnv(elevenlabsSoundDefinition, input.readEnv))
    ),
  ];
}

/** What one sweep did. */
export interface SweepResult {
  readonly ran: boolean;
  readonly tried: number;
  readonly deleted: number;
  readonly absent: number;
  readonly failed: number;
  readonly unsupported: number;
  readonly pruned: number;
}

const notRun: SweepResult = {
  ran: false,
  tried: 0,
  deleted: 0,
  absent: 0,
  failed: 0,
  unsupported: 0,
  pruned: 0,
};

export function createVendorItemJobs(input: {
  readonly queries: VendorItemQueries;
  /** Each vendor's forgetters, by the adapter family that records the items. */
  readonly forgetters: Readonly<Record<string, readonly VendorItemForgetter[]>>;
  readonly limits: () => ClearingLimits | undefined;
  readonly now: () => number;
}) {
  function forgetterFor(item: DueVendorItem) {
    return input.forgetters[item.vendor]?.find((one) =>
      one.kinds.includes(item.kind)
    );
  }

  return {
    /**
     * One run: every due item, oldest first, deleted by its own id and read back, one at a time,
     * then cleared rows past their week go. Nothing is listed at the vendor.
     */
    async sweep(signal?: AbortSignal): Promise<SweepResult> {
      const limits = input.limits();
      if (limits === undefined) return notRun;
      const started = input.now();
      const due = await input.queries.due({
        now: started,
        madeBefore: started - limits.settleMs,
        limit: limits.batch,
      });
      const counts = { deleted: 0, absent: 0, failed: 0, unsupported: 0 };
      /* oxlint-disable eslint/no-await-in-loop -- One delete at a time, so a vendor is never flooded. */
      for (const item of due) {
        if (signal?.aborted === true) break;
        const forgetter = forgetterFor(item);
        const outcome: ForgetOutcome =
          forgetter === undefined || item.ref === undefined
            ? "unsupported"
            : await forgetter.forget(
                { kind: item.kind, ref: item.ref, place: item.place },
                signal ?? AbortSignal.timeout(60_000)
              );
        const now = input.now();
        const attempts = item.attempts + 1;
        const clearing = clearingOf(
          outcome,
          { ageMs: now - item.madeAt, attempts, now },
          limits
        );
        const cleared = clearing.cleared ? clearing.how : undefined;
        if (cleared === "absent") counts.absent += 1;
        else if (cleared === "deleted") counts.deleted += 1;
        else if (outcome === "unsupported") counts.unsupported += 1;
        else counts.failed += 1;
        await input.queries.noteTry({
          id: item.id,
          outcome,
          attempts,
          clearedAt: clearing.cleared ? now : undefined,
          nextTryAt: clearing.cleared ? undefined : clearing.nextTryAt,
        });
      }
      /* oxlint-enable eslint/no-await-in-loop */
      const pruned = await input.queries.prune(
        input.now() - limits.keepClearedMs
      );
      return { ran: true, tried: due.length, ...counts, pruned };
    },

    /** What is still kept at one vendor, from the record. */
    async report(vendor = "elevenlabs"): Promise<ClearingReport> {
      return clearingReport(await input.queries.kept(vendor));
    },

    /**
     * Someone cleared these on the vendor's website by hand (SNA5): the record's rows of those
     * kinds made before `before` are marked cleared, `by_hand`. Nothing goes to the vendor.
     */
    async clearedByHand(clearing: {
      readonly vendor?: string | undefined;
      readonly kinds: readonly ByHandKind[];
      readonly before: number;
    }): Promise<number> {
      return input.queries.clearedByHand({
        vendor: clearing.vendor ?? "elevenlabs",
        kinds: clearing.kinds,
        before: clearing.before,
        now: input.now(),
      });
    },

    /**
     * What the doctor says: an item of ours kept past `overdueAfterMs`, and apart from it, a job
     * with nothing to pace it by, which cannot clear anything.
     */
    async doctorIssues(vendor = "elevenlabs"): Promise<{
      readonly overdue: string | undefined;
      readonly notRunning: string | undefined;
    }> {
      const overdue = overdueProblem(
        vendor,
        clearingReport(await input.queries.kept(vendor)),
        input.now()
      );
      return {
        overdue,
        notRunning:
          input.limits() === undefined
            ? "The job that deletes what we made at a vendor cannot run: config/settings.ts has no vendorItems entry to pace it by."
            : undefined,
      };
    },
  };
}

export type VendorItemJobs = ReturnType<typeof createVendorItemJobs>;
