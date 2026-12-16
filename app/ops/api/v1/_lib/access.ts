/**
 * The operator API's door (decisions OV10 and OV21; review findings D1 and D8). A cookie sitting
 * from `/ops/session` opens it, and nothing else does: no bearer, because the one token signs
 * every cookie and a bearer read has no actor, and a request that carries any `Authorization`
 * header is refused outright. The proxy says the same, and this checks again, so no route rests
 * on the proxy having run.
 *
 * The ledger first, then the read. An aggregate view writes `operator.audit_read` once per
 * sitting, view and minute. A per-person view writes on that person's own chain, once per
 * sitting, view, person and minute, so a second card opened in the same minute is on the second
 * person's chain too; a trace read writes `operator.trace_read` on its person's chain. A row that
 * could not be written means a 503, and nothing is read.
 *
 * People appear as aliases scoped to the sitting, never as a stored hash: a new sitting gets new
 * aliases, so no alias outlives the sitting it was shown in.
 */
import { ledgerKeyring } from "@app/_lib/ledger-keyring";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { appendAuditEvent } from "@db/services/audit/ledger";
import {
  operatorCookie,
  operatorToken,
  readOperatorSession,
} from "@shared/identity/operator-access";
import type { ApiSitting } from "../answers/aliases";
import { refusal } from "./shape";

/** Every view the API has, as it goes on the ledger: `ops.api.<view>`. */
const apiViews = [
  "meta",
  "overview",
  "series",
  "spans",
  "models",
  "tools",
  "vendors",
  "cost",
  "economics",
  "kpis",
  "cohorts",
  "funnels",
  "accounts",
  "account",
  "traffic",
  "resources",
  "slo",
  "counters",
  "alerts",
  "traces",
  "trace",
  "stream",
  "schema",
] as const;
export type ApiView = (typeof apiViews)[number];

export type { ApiSitting } from "../answers/aliases";

function cookieOf(request: Request, name: string) {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at === -1) continue;
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/**
 * The sitting this request proves, or the answer it gets instead. No ledger row: the stream
 * checks this on every tick, and writes its row each minute on its own.
 */
export function sittingOf(
  request: Request,
  now: number
): { readonly sitting: ApiSitting } | { readonly refused: Response } {
  if (!operatorToken()) return { refused: refusal(request, "not_found") };
  if (request.method !== "GET" && request.method !== "HEAD") {
    return { refused: refusal(request, "method") };
  }
  if (request.headers.has("authorization")) {
    return { refused: refusal(request, "bearer_refused") };
  }
  const session = readOperatorSession(
    cookieOf(request, operatorCookie.name),
    now
  );
  if (!session) return { refused: refusal(request, "no_sitting") };
  return { sitting: session };
}

const minuteMs = 60_000;

/** The person a per-person view is about: their alias in this sitting, and their ledger chain. */
export interface ViewedPerson {
  readonly alias: string;
  /** The keyed subject hash their chain is under, where the ledger knows one. */
  readonly subject: string | undefined;
}

/** Write the view's row, deduplicated as the plan says. Throws when it cannot be written. */
export async function recordApiRead(input: {
  readonly sitting: ApiSitting;
  readonly view: ApiView;
  readonly now: number;
  readonly person?: ViewedPerson | undefined;
  readonly traceId?: string | undefined;
}) {
  const minute = String(Math.floor(input.now / minuteMs));
  const keyring = ledgerKeyring();
  const who =
    input.traceId !== undefined
      ? `trace:${input.traceId}`
      : input.person !== undefined
        ? input.person.alias
        : undefined;
  const dedupeKey =
    who === undefined
      ? `ops:${input.sitting.id}:${input.view}:${minute}`
      : `ops:${input.sitting.id}:${input.view}:${who}:${minute}`;
  await appendAuditEvent(
    db,
    {
      type:
        input.traceId === undefined
          ? "operator.audit_read"
          : "operator.trace_read",
      // Without the ledger's key a row can still say this happened, and not which sitting.
      actor: keyring
        ? { kind: "operator", id: `ops:${input.sitting.id}` }
        : { kind: "operator" },
      subject: input.person?.subject,
      reasonCode: `ops.api.${input.view}`,
      traceId: input.traceId,
      dedupeKey,
    },
    { keyring, now: () => input.now }
  );
}

/**
 * Every API route starts here, before it reads anything: the door, then the ledger. What comes
 * back is the sitting and the clock the read must use, or the answer to give instead.
 */
export async function openOperatorApiRead(
  request: Request,
  view: ApiView,
  options: {
    readonly now?: number | undefined;
    readonly person?: ViewedPerson | undefined;
    readonly traceId?: string | undefined;
  } = {}
): Promise<
  | { readonly sitting: ApiSitting; readonly now: number }
  | { readonly refused: Response }
> {
  const now = options.now ?? Date.now();
  const door = sittingOf(request, now);
  if ("refused" in door) return door;
  try {
    await recordApiRead({
      sitting: door.sitting,
      view,
      now,
      person: options.person,
      traceId: options.traceId,
    });
  } catch (cause) {
    // Decision O3: a read that could not be recorded does not happen.
    console.error(`[ops api] view not recorded: ${errorTagOf(cause)}`);
    return { refused: refusal(request, "unavailable") };
  }
  return { sitting: door.sitting, now };
}
