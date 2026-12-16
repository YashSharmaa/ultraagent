/**
 * The two ways to write to the audit ledger, and the difference between them is the point.
 * `require` is for what must not happen without a row: it throws, and the action stops.
 * `record` is for what has happened or only read something: it never throws, and a failure
 * is loud, with a log line and a counted gap, and costs the record rather than the turn.
 */
import { AuditUnavailableError } from "@core/audit/events";
import type { AuditEventInput } from "@core/audit/events";
import { errorTagOf } from "@core/telemetry/sanitize";
import type { TelemetryHub } from "./telemetry";

export interface AuditLedger {
  /** Throws `AuditUnavailableError` when the row could not be written. */
  require(event: AuditEventInput): Promise<void>;
  /** False when the row could not be written. It never throws. */
  record(event: AuditEventInput): Promise<boolean>;
  /**
   * One person's link to their rows goes now: they were turned away, and hold nothing here
   * beyond what section 13 says. Erasure with a legal floor asks for a later date.
   */
  forgetSubject(subject: string, at?: Date): Promise<void>;
  /** A keyed hash for a trace attribute or a source, whose key moves on after 35 days. */
  traceRef(kind: string, value: string): string | undefined;
}

export interface LedgerWriter {
  append(event: AuditEventInput): Promise<void>;
  /** A purchase's row is signed now rather than within the hour. It must not throw. */
  afterPurchase?(): void;
  forgetSubject?(subject: string, at: Date): Promise<void>;
  traceRef?(kind: string, value: string): string | undefined;
}

async function appended(writer: LedgerWriter, event: AuditEventInput) {
  await writer.append(event);
  if (event.type.startsWith("purchase.")) writer.afterPurchase?.();
}

export function createLedger(input: {
  readonly writer: LedgerWriter | undefined;
  readonly telemetry: TelemetryHub;
  readonly now: () => number;
  readonly onError: (line: string) => void;
}): AuditLedger {
  const { writer, telemetry, now, onError } = input;
  // `kind` says which way it went, which is what AL9's line tells the founders (decision AA4):
  // `refused`, the action stopped; `unrecorded`, it went ahead with no row.
  const failed = (
    event: AuditEventInput,
    cause: unknown,
    kind: "refused" | "unrecorded"
  ) => {
    const tag = errorTagOf(cause);
    telemetry.metric("audit.write_failures", 1, {
      type: event.type,
      error_tag: tag,
      kind,
    });
    // A gap is a record that is missing while what it records went ahead (`record`). A refusal
    // left nothing to record: the action stopped, so it is a write failure and never a gap (KI4).
    if (kind === "unrecorded") {
      telemetry.metric("audit.gap_count", 1, { type: event.type });
    }
    // Loud on purpose. A gap in the ledger is someone's problem right now.
    onError(`[audit] could not record ${event.type}: ${tag}`);
  };
  return {
    async require(event) {
      if (!writer) return;
      try {
        await appended(writer, event);
      } catch (cause) {
        failed(event, cause, "refused");
        throw new AuditUnavailableError(cause);
      }
    },
    async record(event) {
      if (!writer) return true;
      try {
        await appended(writer, event);
        return true;
      } catch (cause) {
        failed(event, cause, "unrecorded");
        return false;
      }
    },
    async forgetSubject(subject, at) {
      await writer?.forgetSubject?.(subject, at ?? new Date(now()));
    },
    traceRef: (kind, value) => writer?.traceRef?.(kind, value),
  };
}
