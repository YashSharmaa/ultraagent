/**
 * The usage meter (decision OV8): what each identity did, counted off the critical path at the
 * chokepoints that already exist, and written by `db/services/usage.ts` behind a bounded buffer.
 *
 * - **Deny by default.** A market's events are written only where `features.usageCounts` is on,
 *   which is off in `launchFeatures` and on for the founders at `internal` (FD1). Turning it on
 *   for testers needs the approved notice: a beta-gate item.
 * - **Keyed by a purpose-made pseudonym.** The meter is handed a subject hash and writes the usage
 *   key's ref over it (`shared/identity/usage-ref.ts`), so the counts join no other table by
 *   themselves.
 * - **Never lost in silence.** A row the buffer has to let go counts on
 *   `telemetry.dropped{type: usage_row}`, as a cost row does.
 *
 * Nothing a person said reaches it: an event is a type, a code, a count or a duration.
 */
import type { Population } from "@core/telemetry/population";
import type { UsageEvent } from "@core/telemetry/usage";
import { usageIdentityRef } from "@shared/identity/usage-ref";
import type { UsageRow } from "@db/services/usage";
import type { TelemetryHub } from "./telemetry";
import { BackgroundRows } from "./telemetry";

/** One event, as a chokepoint hands it over. */
interface UsageNote {
  /** The subject hash the chokepoint already holds. Never stored as itself. */
  readonly subject: string;
  readonly market: string;
  /** At the door: the account's own ref and channel, and the population it was admitted as. */
  readonly personRef?: string | undefined;
  readonly channel?: string | undefined;
  readonly population?: Population | undefined;
  readonly event: UsageEvent;
}

export interface UsageMeter {
  /** Count one event. Never throws and never waits: a count must not hold up a turn. */
  note(note: UsageNote): void;
  /** Write out what is buffered, as a stop or a test asks. */
  flush(): Promise<void>;
}

export interface UsageMeterOptions {
  readonly telemetry: TelemetryHub;
  /** Whether a market writes usage rows at all: its `features.usageCounts`, read per batch. */
  readonly countsIn: (market: string) => Promise<boolean>;
  readonly write: (rows: readonly UsageRow[]) => Promise<void>;
  readonly onError: (cause: unknown) => void;
}

const usageRowLimit = 5000;

export function createUsageMeter(options: UsageMeterOptions): UsageMeter {
  const rows = new BackgroundRows<UsageRow>(
    async (batch) => {
      // Deny by default, decided per batch so a toggle reaches rows already buffered.
      const markets = [...new Set(batch.map((row) => row.market))];
      const allowed = new Set<string>();
      /* oxlint-disable eslint/no-await-in-loop -- A few markets a batch, each read from the plane. */
      for (const market of markets) {
        if (await options.countsIn(market).catch(() => false)) {
          allowed.add(market);
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      const counted = batch.filter((row) => allowed.has(row.market));
      if (counted.length > 0) await options.write(counted);
    },
    options.onError,
    usageRowLimit,
    (count) => {
      options.telemetry.metric("telemetry.dropped", count, {
        type: "usage_row",
      });
    }
  );
  return {
    note(note) {
      try {
        rows.add([
          {
            identityRef: usageIdentityRef(note.subject),
            personRef: note.personRef,
            market: note.market,
            channel: note.channel,
            population: note.population,
            event: note.event,
          },
        ]);
      } catch (cause) {
        options.onError(cause);
      }
    },
    flush: () => rows.flush(),
  };
}
