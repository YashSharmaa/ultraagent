/**
 * A fake Gmail that limits as Google does (the Google rate-limit fix, GRL1 to GRL6): one user's
 * requests in flight past `concurrent` and starts past `perWindow` in a window are answered 429
 * with a `Retry-After` and Google's JSON error body (`error.errors[0].reason`, `error.status`
 * `RESOURCE_EXHAUSTED`), whose words carry a planted sentence a test looks for everywhere it must
 * not be. Answers take `latencyMs` on whatever clock the test runs, so a fake clock drives it. An
 * in-process `fetch` for an adapter's `deps.fetch`; every message is made up.
 */
import { gmailMessage } from "./fake-google";

export const plantedSentence =
  "PLANTED: the quiet heron counts seven lanterns at noon";

export interface FakeGmailOptions {
  /** Messages in the inbox, `m0` newest. */
  readonly messages: number;
  /** One user's requests in flight that it takes; one more is a 429. */
  readonly concurrent?: number;
  /** Requests it starts in one window; one more is a 429 until the window ends. */
  readonly perWindow?: number;
  readonly windowMs?: number;
  readonly latencyMs?: number;
  /** A test's own answer for a request, before any limit is read. */
  readonly script?: (request: SeenRequest) => Response | undefined;
  /**
   * Google's quota a user (decision LQC2): at most this many units in any minute, each request
   * priced by Gmail's own table, read 2026-12-02 (a listing 5, a message's headers 20 and its whole
   * 60, a thread 40 and whole 120), and one past it a 429 with Google's error body and no wait named,
   * as Google answers a live count, its `ErrorInfo` naming the quota. Priced here on its own, never by the adapter's
   * table, so a wrong price there shows as a 429 here.
   */
  readonly unitsPerMinute?: number;
}

/** What Google charges for one request, by its own table (`unitsPerMinute`). */
export function googleUnitsOf(method: string, url: URL) {
  const path = url.pathname.replace(/^.*\/users\/me/u, "");
  const whole = ["full", "raw", "html"].includes(
    url.searchParams.get("format") ?? ""
  );
  if (method === "GET" && path === "/messages") return 5;
  if (method === "GET" && /^\/messages\/[^/]+$/u.test(path))
    return whole ? 60 : 20;
  if (method === "GET" && /^\/threads\/[^/]+$/u.test(path))
    return whole ? 120 : 40;
  if (path === "/messages/send") return 100;
  if (method === "POST" && path === "/drafts") return 10;
  return 20;
}

export interface SeenRequest {
  readonly at: number;
  readonly method: string;
  readonly path: string;
  /** Requests in flight for this user when it came, itself included. */
  readonly inFlight: number;
  status?: number;
}

/**
 * Google's error body for a limit, as its guides show it, with the planted words in it. A spent rate
 * quota also carries the `ErrorInfo` every Google error carries (AIP-193), `RATE_LIMIT_EXCEEDED` in
 * `googleapis.com` with its quota's metric and limit, as `google/api/error_reason.proto` shows it
 * (read 2026-12-02); a 429 for too many requests in flight carries none.
 */
function googleLimitBody(
  reason: string,
  status = "RESOURCE_EXHAUSTED",
  code = 429,
  quota = false
) {
  const error = {
    code,
    message: plantedSentence,
    errors: [{ message: plantedSentence, domain: "usageLimits", reason }],
    status,
  };
  if (!quota) return { error };
  return {
    error: {
      ...error,
      details: [
        {
          "@type": "type.googleapis.com/google.rpc.ErrorInfo",
          reason: "RATE_LIMIT_EXCEEDED",
          domain: "googleapis.com",
          metadata: {
            service: "gmail.googleapis.com",
            quota_metric: "gmail.googleapis.com/made_up_units",
            quota_limit: "MadeUpUnitsPerMinutePerUser",
          },
        },
      ],
    },
  };
}

export function limited(
  reason: string,
  retryAfterSeconds: number | undefined,
  code = 429,
  quota = false
) {
  return Response.json(
    googleLimitBody(reason, "RESOURCE_EXHAUSTED", code, quota),
    {
      status: code,
      headers:
        retryAfterSeconds === undefined
          ? {}
          : { "retry-after": String(retryAfterSeconds) },
    }
  );
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export function fakeGmailWithLimits(options: FakeGmailOptions) {
  const concurrent = options.concurrent ?? 4;
  const windowMs = options.windowMs ?? 1000;
  const latencyMs = options.latencyMs ?? 40;
  const seen: SeenRequest[] = [];
  const sends: string[] = [];
  let inFlight = 0;
  let windowStart = Number.NEGATIVE_INFINITY;
  let windowCount = 0;
  /** Each request Google counted against the user's minute, when and at how many units. */
  const charged: { at: number; units: number }[] = [];

  function answer(request: Request, hit: SeenRequest): Response {
    const scripted = options.script?.(hit);
    if (scripted) return scripted;
    if (hit.inFlight > concurrent) return limited("rateLimitExceeded", 1);
    if (options.unitsPerMinute !== undefined) {
      const units = googleUnitsOf(request.method, new URL(request.url));
      const since = Date.now() - 60_000;
      const used = charged
        .filter(({ at }) => at > since)
        .reduce((sum, spend) => sum + spend.units, 0);
      // Google counts the refused request too.
      charged.push({ at: Date.now(), units });
      if (used + units > options.unitsPerMinute) {
        return limited("rateLimitExceeded", undefined, 429, true);
      }
    }
    const now = Date.now();
    if (now >= windowStart + windowMs) {
      windowStart = now;
      windowCount = 0;
    }
    windowCount += 1;
    if (options.perWindow !== undefined && windowCount > options.perWindow) {
      const left = Math.max(
        1,
        Math.ceil((windowStart + windowMs - now) / 1000)
      );
      return limited("userRateLimitExceeded", left);
    }
    const url = new URL(request.url);
    if (url.pathname.endsWith("/messages")) {
      const most = Number(url.searchParams.get("maxResults") ?? "100");
      const count = Math.min(most, options.messages);
      return Response.json({
        messages: Array.from({ length: count }, (_, at) => ({
          id: `m${String(at)}`,
          threadId: `t${String(at)}`,
        })),
      });
    }
    if (request.method === "POST" && url.pathname.endsWith("/drafts")) {
      return Response.json({ id: "d1", message: { threadId: "t0" } });
    }
    const thread = /\/threads\/(t\d+)$/u.exec(url.pathname)?.[1];
    if (thread) {
      const at = Number(thread.slice(1));
      return Response.json({
        id: thread,
        messages: [
          gmailMessage(
            `m${String(at)}`,
            thread,
            `Sender ${String(at)} <sender${String(at)}@mail.example>`,
            `Subject ${String(at)}`,
            `A made-up note, number ${String(at)}.`
          ),
        ],
      });
    }
    if (url.pathname.endsWith("/messages/send")) {
      sends.push(hit.path);
      return Response.json({ id: `s${String(sends.length)}`, threadId: "t0" });
    }
    const id = /\/messages\/(m\d+)$/u.exec(url.pathname)?.[1];
    if (id) {
      const at = Number(id.slice(1));
      return Response.json(
        gmailMessage(
          id,
          `t${String(at)}`,
          `Sender ${String(at)} <sender${String(at)}@mail.example>`,
          `Subject ${String(at)}`,
          `A made-up note, number ${String(at)}.`
        )
      );
    }
    return Response.json({ error: { code: 404 } }, { status: 404 });
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    inFlight += 1;
    const hit: SeenRequest = {
      at: Date.now(),
      method: request.method,
      path: new URL(request.url).pathname,
      inFlight,
    };
    seen.push(hit);
    try {
      await pause(latencyMs);
      const response = answer(request, hit);
      hit.status = response.status;
      return response;
    } finally {
      inFlight -= 1;
    }
  };

  return {
    fetch,
    seen,
    sends,
    maxInFlight: () => Math.max(0, ...seen.map((hit) => hit.inFlight)),
    /** The most units Google counted in any minute that ended at one of its requests. */
    peakMinuteUnits: () =>
      Math.max(
        0,
        ...charged.map(({ at }) =>
          charged
            .filter((spend) => spend.at > at - 60_000 && spend.at <= at)
            .reduce((sum, spend) => sum + spend.units, 0)
        )
      ),
    limitedCount: () => seen.filter((hit) => hit.status === 429).length,
  };
}
