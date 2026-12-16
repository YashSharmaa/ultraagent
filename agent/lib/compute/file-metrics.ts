/**
 * Every file that crosses a code job's machine, counted from day one (observability plan 6.4): what
 * came in and from where, what went back out or was refused and why, and every picture sized for
 * the model to see. Each label is typed by its closed list in `core/telemetry/compute.ts` (HX140),
 * so no path, file name, command, package or host can ever be one. The bytes themselves go on the
 * ledger's compute rows, not here.
 */
import type {
  ComputeFileKind,
  ComputeFileOutcome,
  ComputeFileType,
} from "@core/telemetry/compute";
import { traceMetric } from "../messaging/trace";

export function noteComputeFile(labels: {
  readonly market: string | undefined;
  readonly kind: ComputeFileKind;
  readonly outcome: ComputeFileOutcome;
  /** A refusal's code, or which way it went, from the closed list (HX140). */
  readonly type?: ComputeFileType | undefined;
}) {
  traceMetric("compute.files", 1, {
    market: labels.market,
    kind: labels.kind,
    outcome: labels.outcome,
    type: labels.type,
  });
}
