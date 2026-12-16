import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ledgerKeyring } from "@app/_lib/ledger-keyring";
import { db } from "@db";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { primeFiringBanner } from "./banner";
import {
  operatorCookie,
  operatorToken,
  readOperatorSession,
} from "@shared/identity/operator-access";

export type OperatorView =
  | "overview"
  | "dashboard"
  | "markets"
  | "market"
  | "adapters"
  | "adapter"
  | "decisions"
  | "audit"
  | "traces"
  | "trace"
  | "slo"
  | "portal"
  | "cost"
  | "incidents"
  | "rights"
  | "prompts"
  | "prompt"
  | "feedback"
  | "waitlist";

/**
 * Every console page starts here, before it reads anything. It checks the session itself, so
 * no page rests on the proxy having run, and it writes the view to the ledger first: a view
 * that could not be recorded throws, and shows nothing. A page that reads itself again on a
 * timer writes one row per sitting and minute, as the API does (OV10), so its row still means
 * someone was looking.
 */
export async function openOperatorView(
  view: OperatorView,
  traceId?: string,
  options: {
    readonly oncePerMinute?: boolean;
    /** The person whose trace this is, so the read is on their own record (finding 255). */
    readonly subject?: string | undefined;
  } = {}
) {
  if (!operatorToken()) notFound();
  const jar = await cookies();
  const now = Date.now();
  const session = readOperatorSession(jar.get(operatorCookie.name)?.value, now);
  if (!session) redirect("/ops/login");
  const keyring = ledgerKeyring();
  await appendAuditEvent(
    db,
    {
      type:
        traceId === undefined ? "operator.audit_read" : "operator.trace_read",
      // Without the ledger's key a row can still say this happened, and not which sitting.
      actor: keyring
        ? { kind: "operator", id: `ops:${session.id}` }
        : { kind: "operator" },
      reasonCode: `ops.${view}`,
      traceId,
      subject: options.subject,
      dedupeKey:
        options.oncePerMinute === true
          ? `ops:${session.id}:${view}:${String(Math.floor(now / 60_000))}`
          : undefined,
    },
    { keyring, now: () => now }
  );
  // The frame's alert banner, read for this request once the view is on the ledger.
  await primeFiringBanner();
  return now;
}
