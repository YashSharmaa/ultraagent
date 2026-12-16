/**
 * An app's first read after connecting, for the operators and never in a chat (OLK23). The first
 * read of an app the connection service holds, within `appCatalogue.firstReadWithinMs` of its
 * connecting, is taken once whatever it came to; one that failed as not connected or refused is
 * counted by app and market alone (`apps.first_read_failed`, which pages AL8). On 2026-11-27 the
 * founders' Outlook went active, our fixed line promised reads, and its first read could not be
 * made; nothing told an operator, and the founders asked whether to drop Outlook.
 *
 * A refusal of ours over what was asked (a file, more messages than one change may carry), a
 * limit (the month's calls, a spend ceiling, a rate) or the service being down is no sign that the
 * connection cannot read, so it is taken as the first read and not counted.
 */
import { appCatalogue } from "@config/settings";
import { appErrorCodes } from "@core/ports/apps";
import { PortError } from "@core/ports/common";
import { claimFirstRead } from "@db/services/app-connections";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";

/** What a first read came to, as it is counted. */
type FirstReadOutcome = "read" | "not_connected" | "refused" | "other";

/** The sign-in no longer works there: only connecting again helps. */
const notConnected: ReadonlySet<string> = new Set([
  "connector.unauthorized",
  appErrorCodes.reconnect,
]);

/** The account, the app, the service or our own gate would not let it read at all. */
const refused: ReadonlySet<string> = new Set([
  "connector.forbidden",
  "connector.unsupported",
  appErrorCodes.notOffered,
  appErrorCodes.proxyRefused,
  appErrorCodes.retentionUnproven,
  appErrorCodes.routeRefused,
  appErrorCodes.policyRefused,
  appErrorCodes.keyRefused,
  appErrorCodes.sharedAppRefused,
  appErrorCodes.ownerMismatch,
  appErrorCodes.sessionMismatch,
]);

/** A read's refusal as the first read counts it, by its code alone. */
export function firstReadOutcomeOfCode(code: string): FirstReadOutcome {
  if (notConnected.has(code)) return "not_connected";
  return refused.has(code) ? "refused" : "other";
}

/** A read's failure as the first read counts it: a port's code, or anything else as other. */
export function firstReadOutcomeOf(cause: unknown): FirstReadOutcome {
  return cause instanceof PortError
    ? firstReadOutcomeOfCode(cause.code)
    : "other";
}

/**
 * The read of `row` this was, taken as its first if it is one: counted for the operators where it
 * failed as not connected or refused. A claim that cannot be written counts nothing, and never
 * holds up the read it is about.
 */
export async function noteFirstRead(
  row: {
    readonly id: string;
    readonly activatedAt?: Date | null | undefined;
    readonly firstReadAt?: Date | null | undefined;
  },
  outcome: FirstReadOutcome,
  now = new Date()
) {
  // Read already, or connected longer ago than a day: nothing to take, and no query for it.
  if (
    (row.firstReadAt !== undefined && row.firstReadAt !== null) ||
    (row.activatedAt !== undefined &&
      row.activatedAt !== null &&
      row.activatedAt.getTime() <=
        now.getTime() - appCatalogue.firstReadWithinMs)
  ) {
    return;
  }
  try {
    const first = await claimFirstRead({
      id: row.id,
      now,
      withinMs: appCatalogue.firstReadWithinMs,
    });
    if (
      first !== undefined &&
      (outcome === "not_connected" || outcome === "refused")
    ) {
      traceMetric("apps.first_read_failed", 1, {
        app: first.app,
        market: first.market,
        outcome,
      });
    }
  } catch (cause) {
    logFailure("app first read", cause);
  }
}
