/**
 * The Linq client, and what its failures mean to us. Retries are ours, against the
 * caller's deadline: the SDK's own would run past it and would retry things Linq says
 * not to. No error message leaves here, because Linq's can echo what was sent.
 */
import { APIError, APIUserAbortError, LinqAPIV3 } from "@linqapp/sdk";
import { ChannelSendError, landingOfThrow } from "@core/ports/channel";
import type {
  Outcome,
  SendFailureClass,
  SendLanding,
} from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";

/** Named here so that no environment variable can send this traffic somewhere else. */
const apiBaseUrl = "https://api.linqapp.com/api/partner";
/** The one host Linq serves attachments from, by its own docs. */
export const attachmentHost = "cdn.linqapp.com";

const requestTimeoutMs = 10_000;
const maxAttempts = 3;
const attemptPauseMs = 300;
/** Linq says to prefer Retry-After and try again. Past this the caller keeps the send. */
const maxRateWaitMs = 10_000;

export function createLinqClient(deps: Pick<AdapterDeps, "env" | "fetch">) {
  const apiKey = deps.env.LINQ_API_KEY;
  if (!apiKey) {
    throw new PortError("linq.no_key", "LINQ_API_KEY is not set.");
  }
  return new LinqAPIV3({
    apiKey,
    webhookSecret: null,
    baseURL: apiBaseUrl,
    fetch: deps.fetch,
    maxRetries: 0,
    timeout: requestTimeoutMs,
    logLevel: "off",
  });
}

interface HttpFailure {
  readonly status: number;
  readonly code?: number | undefined;
  readonly retryAfterSeconds?: number | undefined;
}

function isApiError(cause: unknown): cause is APIError {
  return cause instanceof APIError;
}

function httpFailureOf(cause: unknown): HttpFailure | undefined {
  if (!isApiError(cause) || cause.status === undefined) return undefined;
  const header = Number(cause.headers?.get("retry-after") ?? Number.NaN);
  return {
    status: cause.status,
    code: cause.code,
    retryAfterSeconds: Number.isFinite(header) ? header : cause.retry_after,
  };
}

/** Linq's codes for a refusal, which are facts about the send and not failures of it. */
const blockedByCode: ReadonlyMap<
  number,
  Extract<Outcome, { mode: "blocked" }>["reason"]
> = new Map([
  // The recipient said stop. Nothing is queued, and asking again changes nothing.
  [2024, "opt_out"],
  [2026, "policy"],
  // The line cannot deliver right now.
  [2027, "line_flagged"],
  [4008, "line_flagged"],
  // A chat we cannot act in any more.
  [2013, "policy"],
]);

/** A refusal that a caller should hear as an outcome. Everything else is a failure. */
export function blockedOutcome(
  cause: unknown,
  now: number
): Extract<Outcome, { mode: "blocked" }> | undefined {
  const failure = httpFailureOf(cause);
  if (!failure) return undefined;
  if (failure.status === 429) {
    return {
      mode: "blocked",
      reason: "rate",
      retryAfter:
        failure.retryAfterSeconds === undefined
          ? undefined
          : new Date(now + failure.retryAfterSeconds * 1000).toISOString(),
    };
  }
  const reason =
    failure.code === undefined ? undefined : blockedByCode.get(failure.code);
  return reason ? { mode: "blocked", reason } : undefined;
}

export function isAbort(cause: unknown) {
  return cause instanceof APIUserAbortError;
}

/** How long Linq asks to wait, on a 429. It says one second when it says nothing. */
function rateWaitMs(cause: unknown) {
  const failure = httpFailureOf(cause);
  if (failure?.status !== 429) return undefined;
  return Math.max(1, failure.retryAfterSeconds ?? 1) * 1000;
}

/** Linq's 3xxx codes say to retry. Its 4006 says a retry on the same key sends nothing. */
function worthRetrying(cause: unknown) {
  if (isAbort(cause)) return false;
  const failure = httpFailureOf(cause);
  if (!failure) return true;
  if (failure.status === 409 && failure.code === 2009) return true;
  if (failure.status < 500) return false;
  return (
    failure.code === undefined || (failure.code >= 3000 && failure.code < 4000)
  );
}

/** The status and code of a failure, and never Linq's words. */
export function asPortError(cause: unknown) {
  if (cause instanceof PortError) return cause;
  if (isAbort(cause)) {
    return new PortError("linq.aborted", "The call to Linq was cancelled.");
  }
  const failure = httpFailureOf(cause);
  if (!failure) {
    return new PortError("linq.unreachable", "Linq could not be reached.", {
      retryable: true,
    });
  }
  const code =
    failure.code === undefined ? "" : ` with code ${String(failure.code)}`;
  return new PortError(
    `linq.http_${String(failure.status)}`,
    `Linq answered ${String(failure.status)}${code}.`,
    { retryable: failure.status >= 500 }
  );
}

export function statusOf(cause: unknown) {
  return httpFailureOf(cause)?.status;
}

/**
 * Whether one request that threw may have reached Linq (RW1, LAH7): Linq's own 4xx answer says it
 * never went; a 5xx, a request that broke after it was written, or a stop part way may have.
 */
export function landingOfRequest(cause: unknown): SendLanding {
  const status = statusOf(cause);
  if (status !== undefined) return status >= 500 ? "unknown" : "not_sent";
  return landingOfThrow(cause);
}

function classOf(cause: unknown, failed: PortError): SendFailureClass {
  const status = statusOf(cause);
  if (status === undefined) {
    return failed.code === "linq.unreachable" || failed.code === "linq.aborted"
      ? "unreachable"
      : "other";
  }
  if (status >= 500) return "server";
  if (status === 429) return "rate";
  if (status === 401 || status === 403) return "forbidden";
  if (status === 413) return "too_large";
  return "bad_request";
}

/**
 * A message's send that failed, as the port's send failure (RW1, LAH7), with whether any of its
 * requests may have reached Linq. It is resendable only where none did: Linq takes our key, but a
 * resend of one that may have landed is still the founders' call (RW2).
 */
export function sendFailed(cause: unknown, landing: SendLanding) {
  const failed = asPortError(cause);
  return new ChannelSendError(failed.code, failed.message, {
    failure: classOf(cause, failed),
    landing,
    resendable: landing === "not_sent",
    retryable: failed.retryable,
    landed: [],
  });
}

/** Waits, and comes back early if the caller gives up. */
export function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * For a call that is safe to repeat. Stops at the caller's deadline, because a person
 * is waiting and an honest failure line beats a late answer.
 */
export async function withAttempts<TResult>(
  ctl: Ctl,
  now: () => number,
  call: () => Promise<TResult>
): Promise<TResult> {
  const given = () => ctl.signal.aborted;
  /* oxlint-disable eslint/no-await-in-loop -- Each attempt depends on how the last one failed. */
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (cause) {
      const rateWait = rateWaitMs(cause);
      const pauseMs = rateWait ?? attemptPauseMs * attempt;
      const outOfTime =
        ctl.deadlineAt !== undefined && now() + pauseMs >= ctl.deadlineAt;
      const worthIt =
        rateWait === undefined
          ? worthRetrying(cause)
          : rateWait <= maxRateWaitMs;
      if (attempt >= maxAttempts || given() || outOfTime || !worthIt) {
        throw cause;
      }
      await pause(pauseMs, ctl.signal);
      if (given()) throw cause;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** Per-request options: the caller's cancellation, and nothing the SDK would retry. */
export function requestOptions(signal: AbortSignal) {
  return { signal, maxRetries: 0 };
}
