/**
 * The shape of every answer the operator API gives (decision OV10): one envelope, the same
 * headers, and no CORS header at all, so no other site's page can read it. No data is `null`,
 * never 0. Money is in micros, and `floor` says the window held calls nobody could price, so
 * the sum is a floor, not a bill. `suppressedValues` counts what was hidden and why: too few
 * accounts (`small`), or a code that was not on its own closed list.
 */
import type { Population } from "@core/telemetry/population";

const apiVersion = 1;

/** On every `/ops` answer, pages and API alike (review finding D11). */
const opsContentSecurityPolicy =
  "default-src 'self'; connect-src 'self'; frame-ancestors 'none'";

export const apiHeaders = {
  "cache-control": "no-store, no-transform",
  "content-security-policy": opsContentSecurityPolicy,
  "content-type": "application/json; charset=utf-8",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex",
} as const;

/** What a request asked, said back as parsed: codes, numbers and lists of codes only. */
export type QueryEcho = Readonly<
  Record<string, string | number | boolean | readonly string[] | undefined>
>;

/** Where an answer's numbers came from. */
type AnswerSource =
  | "raw"
  | "rollup"
  | "raw_and_rollup"
  | "ledger"
  | "config"
  | "alerts";

export interface AnswerMeta {
  readonly source: AnswerSource;
  /** A figure that is an estimate and not a count, such as a percentile from an hourly mean. */
  readonly estimated: boolean;
  /** Calls nobody could price are in the window, so money here is a floor. */
  readonly floor: boolean;
  /** Values hidden: too few accounts, or a code off its own list. */
  readonly suppressedValues: number;
  /** Something in this answer was hidden for having too few accounts behind it. */
  readonly small: boolean;
  /** The groups the numbers count. */
  readonly population: readonly Population[];
}

export interface Envelope<T> {
  readonly v: typeof apiVersion;
  readonly cell: string;
  readonly generatedAt: string;
  readonly query: QueryEcho;
  readonly data: T;
  readonly meta: AnswerMeta;
}

const quietMeta: AnswerMeta = {
  source: "raw",
  estimated: false,
  floor: false,
  suppressedValues: 0,
  small: false,
  population: [],
};

export function envelopeOf<T>(input: {
  readonly cell: string;
  readonly now: number;
  readonly query: QueryEcho;
  readonly data: T;
  readonly meta?: Partial<AnswerMeta> | undefined;
}): Envelope<T> {
  return {
    v: apiVersion,
    cell: input.cell,
    generatedAt: new Date(input.now).toISOString(),
    query: input.query,
    data: input.data,
    meta: { ...quietMeta, ...input.meta },
  };
}

/** The answer, as JSON. A HEAD gets the same headers and no body. */
export function answer<T>(
  request: Request,
  envelope: Envelope<T>,
  status = 200
) {
  const body = JSON.stringify(envelope);
  return new Response(request.method === "HEAD" ? null : body, {
    status,
    headers: apiHeaders,
  });
}

/** Why a request got nothing, as a code. Nothing about the data, and never an error's words. */
export type RefusalCode =
  | "bad_query"
  | "no_sitting"
  | "bearer_refused"
  | "not_found"
  | "method"
  | "unavailable"
  | "too_many_streams";

const statusOf: Readonly<Record<RefusalCode, number>> = {
  bad_query: 400,
  no_sitting: 401,
  bearer_refused: 401,
  not_found: 404,
  method: 405,
  unavailable: 503,
  too_many_streams: 429,
};

export function refusal(
  request: Request,
  code: RefusalCode,
  detail?: { readonly field?: string | undefined }
) {
  const status = statusOf[code];
  const headers = new Headers(apiHeaders);
  if (code === "method") headers.set("allow", "GET, HEAD");
  const said = new Map<string, string | number>([
    ["v", apiVersion],
    ["error", code],
  ]);
  if (detail?.field !== undefined) said.set("field", detail.field);
  const body =
    request.method === "HEAD" ? null : JSON.stringify(Object.fromEntries(said));
  return new Response(body, { status, headers });
}
