/**
 * Every message on its way out passes here, by whichever door, so a new send cannot forget
 * to be recorded. One row per bubble, whichever way it landed, with a keyed commitment to its
 * words so a message can be recognised and never read. A blocked send also goes on the
 * ledger. None of this is awaited by a person, and a failure costs the record, not the send.
 */
import type { ChannelId } from "@core/control-plane/types";
import type { Outcome } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { AuditLedger } from "./ledger";
import type { TelemetryHub } from "./telemetry";
import { BackgroundRows } from "./telemetry";

export interface DeliveredInput {
  readonly traceId?: string | undefined;
  readonly spanId?: string | undefined;
  readonly turnKey?: string | undefined;
  readonly market: string;
  readonly channel: string;
  readonly adapter?: string | undefined;
  readonly providerMessageId?: string | undefined;
  readonly outcome: Outcome["mode"];
  readonly reason?: string | undefined;
  readonly contentCommit?: string | undefined;
  readonly kind: string;
}

type SourceKind =
  | "web"
  | "mail"
  | "calendar"
  | "contacts"
  | "chat"
  | "notes"
  | "crm"
  | "memory"
  | "user";

export interface SourceInput {
  readonly traceId: string;
  readonly toolCallId?: string | undefined;
  readonly sourceKind: SourceKind;
  readonly sourceRef: string;
  readonly tainted?: boolean | undefined;
}

interface SendNote {
  readonly kind: string;
  readonly channel: ChannelId;
  readonly adapter: string;
  readonly outcomes: readonly Outcome[];
  /** What each outcome said. Only ever hashed. */
  readonly texts?: readonly string[] | undefined;
  readonly ctl: Ctl;
}

export interface SendRecorder {
  note(input: SendNote): void;
  /** What a turn read, as keyed hashes that stop meaning anything with the trace. */
  noteSources(
    kind: SourceKind,
    references: readonly string[],
    ctl: Ctl,
    options?: { readonly tainted?: boolean }
  ): void;
  flush(): Promise<void>;
}

/**
 * That a turn read the web, for "what did you do?", once per turn per kind of read, as a
 * connector's reads are (decision L11), with nothing of what was asked or what came back. It
 * costs the record and never the read, and nothing waits on it.
 */
export function noteWebRead(
  ledger: Pick<AuditLedger, "record">,
  kind: "search" | "page",
  ctl: Ctl
) {
  if (ctl.correlationHash === undefined) return;
  void ledger.record({
    type: "web.read",
    actor: { kind: "agent" },
    subject: ctl.correlationHash,
    market: ctl.market,
    effectClass: "read",
    traceId: ctl.trace?.traceId,
    reasonCode: kind,
    dedupeKey: ctl.trace ? `web.read:${ctl.trace.traceId}:${kind}` : undefined,
  });
}

/**
 * An adapter says why in its own words, and the table holds a code, so one row with a space in it
 * would otherwise be refused and take every row written beside it down with it.
 */
function reasonOf(outcome: Outcome) {
  if (outcome.mode === "native") return undefined;
  return (
    outcome.reason
      .replace(/[^A-Za-z0-9_.:-]+/gu, "_")
      .replace(/^[^A-Za-z0-9]+/u, "")
      .slice(0, 128) || undefined
  );
}

function idOf(outcome: Outcome) {
  return "id" in outcome ? outcome.id : undefined;
}

export function createSendRecorder(input: {
  readonly ledger: AuditLedger;
  readonly telemetry: TelemetryHub;
  readonly writeDelivered?:
    | ((rows: readonly DeliveredInput[]) => Promise<void>)
    | undefined;
  readonly writeSources?:
    | ((rows: readonly SourceInput[]) => Promise<void>)
    | undefined;
  readonly policyVersion: () => string | undefined;
  readonly onError: (cause: unknown) => void;
}): SendRecorder {
  const { ledger, telemetry, onError } = input;
  // What a full buffer had to let go is counted, never lost in silence (3.2; AL14 pages on it).
  const countDropped = (count: number) => {
    telemetry.metric("telemetry.dropped", count, { type: "send_row" });
  };
  const delivered = new BackgroundRows<DeliveredInput>(
    async (rows) => input.writeDelivered?.(rows),
    onError,
    undefined,
    countDropped
  );
  const sources = new BackgroundRows<SourceInput>(
    async (rows) => input.writeSources?.(rows),
    onError,
    undefined,
    countDropped
  );

  return {
    note({ kind, channel, adapter, outcomes, texts, ctl }) {
      const trace = ctl.trace;
      delivered.add(
        outcomes.map((outcome, index) => {
          const text = texts?.[index];
          return {
            traceId: trace?.traceId,
            spanId: trace?.parentSpanId,
            turnKey: trace?.turnKey,
            market: ctl.market,
            channel,
            adapter,
            providerMessageId: idOf(outcome),
            outcome: outcome.mode,
            reason: reasonOf(outcome),
            contentCommit:
              text === undefined ? undefined : ledger.traceRef("content", text),
            kind,
          };
        })
      );
      for (const outcome of outcomes) {
        telemetry.metric("channel.outcome", 1, {
          market: ctl.market,
          channel,
          adapter,
          outcome: outcome.mode,
        });
        if (outcome.mode === "blocked") {
          void ledger.record({
            type: "send.blocked",
            actor: { kind: "agent" },
            subject: ctl.correlationHash,
            market: ctl.market,
            channel,
            adapter,
            traceId: trace?.traceId,
            policyVersion: input.policyVersion(),
            reasonCode: outcome.reason,
          });
        }
      }
    },
    noteSources(kind, references, ctl, options = {}) {
      const trace = ctl.trace;
      if (!trace) return;
      sources.add(
        references.flatMap((reference) => {
          const sourceRef = ledger.traceRef("source", reference);
          return sourceRef
            ? [
                {
                  traceId: trace.traceId,
                  toolCallId: trace.toolCallId,
                  sourceKind: kind,
                  sourceRef,
                  tainted: options.tainted,
                },
              ]
            : [];
        })
      );
    },
    flush: async () => {
      await Promise.all([delivered.flush(), sources.flush()]);
    },
  };
}
