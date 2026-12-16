/**
 * Where the agent hands the usage meter what happened (decision OV8): the door, a tool call
 * settling, an approval, a task starting and ending, a turn closing, a line we started and the
 * first bubble and first real ask. Each hands over a type, a code, a count or a duration, never
 * anything anyone wrote, and none of them waits or can fail a turn.
 *
 * The meter writes only where the market's `features.usageCounts` is on, which is off in
 * `launchFeatures` and on for the founders at `internal` (FD1).
 */
import { productionComposition, usageMeter } from "@compose/production";
import { usageTools } from "@config/usage";
import { ownEntry } from "@core/control-plane/decide";
import { usageToolOf } from "@core/control-plane/usage";
import { populationOf } from "@core/telemetry/population";
import { localDayOf } from "@core/telemetry/usage";
import type { InboundKind, UsageEvent } from "@core/telemetry/usage";
import { db } from "@db";
import { eraseUsage, freezeUsage } from "@db/services/usage";
import { usageIdentityRef, usagePersonRef } from "@shared/identity/usage-ref";
import { logFailure, traceMetric } from "../messaging/trace";

/** One event for one identity, by the subject hash the chokepoint already holds. */
export function countUsage(
  subject: string | undefined,
  market: string | undefined,
  event: UsageEvent
) {
  if (!subject || !market) return;
  try {
    usageMeter.note({ subject, market, event });
  } catch (cause) {
    logFailure("usage count", cause);
  }
}

/**
 * A message in that passed the gate: what makes someone active, and the only event that makes
 * their row. Their local day is worked out here from their own zone, which is never copied.
 *
 * It is also load: `turn.inbound` counts every message in, in every market and population whatever
 * `usageCounts` says, by its kind alone, and `load_15m` reads it (observability plan 3.7, OB-B).
 */
export function countInbound(input: {
  readonly subject: string;
  readonly market: string;
  readonly channel: string;
  readonly userId: string;
  readonly zone: string | null | undefined;
  readonly at: number;
  readonly kind: InboundKind;
}) {
  void (async () => {
    const population = await (async () => {
      const { plane } = await productionComposition.source.effective();
      return populationOf({
        subject: input.subject,
        standing: ownEntry(plane.markets, input.market)?.status,
        internal: productionComposition.internalSubjects().hashes,
        channel: input.channel,
      });
    })().catch((cause: unknown) => {
      logFailure("usage count", cause);
      return undefined;
    });
    const load = {
      market: input.market,
      channel: input.channel,
      kind: input.kind,
    };
    traceMetric(
      "turn.inbound",
      1,
      population === undefined ? load : { ...load, population },
      input.at
    );
    if (population === undefined) return;
    usageMeter.note({
      subject: input.subject,
      market: input.market,
      channel: input.channel,
      personRef: usagePersonRef(input.userId),
      population,
      event: {
        type: "inbound",
        at: input.at,
        kind: input.kind,
        day: localDayOf(input.at, input.zone ?? undefined, input.market),
      },
    });
  })().catch((cause: unknown) => {
    logFailure("usage count", cause);
  });
}

/** A tool call settled: its family's ok, failed or denied, and a job done where its row says so. */
export function countToolCall(input: {
  readonly subject: string | undefined;
  readonly market: string | undefined;
  readonly tool: string;
  readonly outcome: string | undefined;
  readonly at: number;
}) {
  const row = usageToolOf(usageTools, input.tool);
  if (!row) return;
  countUsage(input.subject, input.market, {
    type: "tool",
    at: input.at,
    family: row.family,
    outcome:
      input.outcome === "completed"
        ? "ok"
        : input.outcome === "rejected"
          ? "denied"
          : "failed",
    value: row.value,
  });
}

/**
 * They stopped us, or withdrew AI processing: nothing more is counted for this identity, and
 * what is there freezes and ages out (D14). Never waits on, and never fails, the stop itself.
 */
export function freezeCounts(subject: string) {
  void (async () =>
    freezeUsage(db, {
      identityRefs: [usageIdentityRef(subject)],
      at: new Date(),
    }))().catch((cause: unknown) => {
    logFailure("usage freeze", cause);
  });
}

/** An age pause: their usage rows go, by identity and by person, at once (D14). */
export function forgetCounts(input: {
  readonly subject: string;
  readonly userId: string;
}) {
  void (async () =>
    eraseUsage(db, {
      identityRefs: [usageIdentityRef(input.subject)],
      personRef: usagePersonRef(input.userId),
    }))().catch((cause: unknown) => {
    logFailure("usage forget", cause);
  });
}
