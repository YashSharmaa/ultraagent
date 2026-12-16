/**
 * Composio's REST API v3.1 on the wire: one request at a time, with the key in `x-api-key`, and
 * every refusal turned into one of our closed codes from the HTTP status and Composio's numeric
 * `error.code`, never from its message (apps plan 1.7). This folder is the only place the host
 * appears. Nothing here keeps state.
 */
import { z } from "zod";
import { PortError, VendorStatusError } from "@core/ports/common";
import { appErrorCodes } from "@core/ports/apps";
import type { JsonValue } from "@core/control-plane/types";
import { isJsonValue } from "@core/ports/json-walk";
import type { JsonScan } from "@core/ports/json-bounded";
import {
  AnswerTooLargeError,
  readAllText,
  readJsonKeepingFirst,
} from "@core/ports/read-body";

export const composioBase = "https://backend.composio.dev/api/v3.1";

const errorBodySchema = z.looseObject({
  error: z
    .looseObject({
      code: z.number().optional(),
      status: z.number().optional(),
      // The service's machine-readable name for the error, such as
      // `ToolRouterV2_ProxyExecutionDisabled`: a closed name, never its words (OLK4).
      slug: z.string().optional(),
    })
    .optional(),
});

/** Composio's restriction codes (governance/action-permissions), each to our closed code. */
const restrictionCodes: ReadonlyMap<number, string> = new Map([
  [4306, appErrorCodes.ownerMismatch],
  [1812, appErrorCodes.ownerMismatch],
  [4328, appErrorCodes.notRead],
  [4310, appErrorCodes.policyRefused],
  [4311, appErrorCodes.policyRefused],
  [4324, appErrorCodes.policyRefused],
  [4325, appErrorCodes.policyRefused],
  [4327, appErrorCodes.policyRefused],
  // "Firewall hooks require a paid plan." (seen live 2026-11-21): a hook asked for on the free plan.
  [4300, appErrorCodes.policyRefused],
]);

/** Composio's "session not found" (seen live 2026-11-21 on a deleted session). */
export const sessionNotFoundCode = 4331;

export interface WireAnswer {
  readonly status: number;
  readonly body: JsonValue | undefined;
  readonly vendorCode: number | undefined;
  /** The error's machine-readable name, where it gave one (OLK4). */
  readonly vendorSlug?: string | undefined;
  /** `x-ratelimit-limit`: the account's requests a minute on this route, where it says. */
  readonly rateLimit?: number | undefined;
}

function retryAfterMs(headers: Headers) {
  const value = headers.get("retry-after");
  if (value === null) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

function numberHeader(headers: Headers, name: string) {
  const value = Number(headers.get(name) ?? Number.NaN);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * The body as JSON, checked once here, where it comes in, and in place: every reader after this one
 * reads the same value with no copy (RLY8). `JSON.parse` makes nothing else, so the check costs a
 * walk and never a second copy of the answer.
 */
function parsed(text: string): JsonValue | undefined {
  if (text.trim() === "") return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isJsonValue(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** What the wire says of an answer past its cap: the call ran, and nothing of it is handed on. */
const tooLarge = {
  code: appErrorCodes.tooLarge,
  message: "The connection service's answer was more than one read takes.",
} as const;

function vendorCodeOf(body: JsonValue | undefined) {
  return errorBodySchema.safeParse(body).data?.error?.code;
}

function vendorSlugOf(body: JsonValue | undefined) {
  return errorBodySchema.safeParse(body).data?.error?.slug;
}

/** A refusal as one of our codes. The message is ours; nothing of the body is kept. */
export function refusalOf(answer: WireAnswer, retryAfter?: number): PortError {
  const mapped =
    answer.vendorCode === undefined
      ? undefined
      : restrictionCodes.get(answer.vendorCode);
  if (mapped !== undefined) {
    return new PortError(
      mapped,
      `The connection service refused the call (${String(answer.vendorCode)}).`
    );
  }
  if (answer.status === 429) {
    return new VendorStatusError(
      appErrorCodes.rate,
      "The connection service asked us to slow down.",
      {
        status: 429,
        reason: "rate",
        retryAfterMs: retryAfter,
        retryable: false,
      }
    );
  }
  if (answer.status === 401 || answer.status === 403) {
    return new PortError(
      appErrorCodes.keyRefused,
      "The connection service refused our key."
    );
  }
  if (answer.status >= 500) {
    return new VendorStatusError(
      appErrorCodes.unavailable,
      "The connection service did not answer.",
      { status: answer.status, reason: "backend", retryable: false }
    );
  }
  return new PortError(
    appErrorCodes.badRequest,
    `The connection service turned the request away (${String(answer.status)}).`
  );
}

/**
 * The names of a refusal to relay at all (OLK4): the session will not carry proxy calls, the
 * address is not on the account's own domain, or the service had no sign-in to add. Seen in its
 * documentation (ProxyExecutionDisabled, docs.composio.dev/docs/proxy-execute, 2026-11-27) and
 * named in the design for the rest; matched on the name's last part, as the service prefixes it.
 */
const relayRefusalNames = [
  "ProxyExecutionDisabled",
  "OriginMismatch",
  "MissingAuthContext",
] as const;

const namedRelayRefusal = (slug: string | undefined) =>
  slug !== undefined &&
  relayRefusalNames.some((name) => slug === name || slug.endsWith(`_${name}`));

/**
 * A refusal of the relay route itself, as one of our codes (OLK4). A 401 or a 403 there is the
 * relay refused, never our key: `apps.proxy_refused`, which the gate's account watch leaves alone
 * for this route (`routeOnlyRefusals`), so the whole catalogue never pages for it. Nothing of the
 * body is kept, and nothing here is retried.
 */
export function relayRefusalOf(
  answer: WireAnswer,
  retryAfter?: number
): PortError {
  const mapped =
    answer.vendorCode === undefined
      ? undefined
      : restrictionCodes.get(answer.vendorCode);
  if (mapped !== undefined) {
    return new PortError(
      mapped,
      `The connection service refused the relay (${String(answer.vendorCode)}).`
    );
  }
  if (answer.vendorCode === sessionNotFoundCode) {
    return new PortError(
      appErrorCodes.sessionMismatch,
      "The relay's session is gone."
    );
  }
  if (
    answer.status === 401 ||
    answer.status === 403 ||
    (answer.status === 400 && namedRelayRefusal(answer.vendorSlug))
  ) {
    return new PortError(
      appErrorCodes.proxyRefused,
      `The connection service would not relay the request (${String(answer.status)}).`
    );
  }
  if (answer.status === 402) {
    return new PortError(
      appErrorCodes.planLimit,
      "The connection service's plan allows no more relayed calls."
    );
  }
  if (answer.status === 422) {
    return new PortError(
      appErrorCodes.reconnect,
      "The connection needs connecting again."
    );
  }
  if (answer.status === 429) {
    return new VendorStatusError(
      appErrorCodes.rate,
      "The connection service asked us to slow down.",
      {
        status: 429,
        reason: "rate",
        retryAfterMs: retryAfter,
        retryable: false,
      }
    );
  }
  if (answer.status === 410 || answer.status === 501 || answer.status >= 500) {
    return new VendorStatusError(
      appErrorCodes.unavailable,
      "The connection service did not relay the request.",
      { status: answer.status, reason: "backend", retryable: false }
    );
  }
  return new PortError(
    appErrorCodes.badRequest,
    `The connection service turned the relay away (${String(answer.status)}).`
  );
}

export class ComposioWire {
  readonly #key: string;
  readonly #fetch: typeof fetch;
  readonly #maxAnswerBytes: number;

  /**
   * `maxAnswerBytes` is the most one answer's body may hold (`vendorCalls.answerBytes`, or
   * `appCatalogue.pageAnswerBytes` for the operator's catalogue refresh): the one cap on every
   * relayed and app call, since every one comes through here (RLY9).
   */
  constructor(key: string, fetchImpl: typeof fetch, maxAnswerBytes: number) {
    this.#key = key;
    this.#fetch = fetchImpl;
    this.#maxAnswerBytes = maxAnswerBytes;
  }

  /**
   * One request. Never retried here: a caller that may try again says so itself. A body past the
   * cap is read no further: an answer that said the call worked fails as `apps.too_large`, never
   * a part of it handed on as the whole; a refusal that long keeps its status and loses only its
   * body, which nothing here keeps anyway.
   */
  async send(
    method: "GET" | "POST" | "DELETE",
    path: string,
    options: {
      readonly body?: JsonValue | undefined;
      readonly query?: Readonly<Record<string, string | undefined>> | undefined;
      readonly signal: AbortSignal;
      /** Told the answer's size, for the call's span (`Ctl.noteAnswerBytes`, RLY54). */
      readonly noteBytes?: ((bytes: number) => void) | undefined;
      /**
       * An app's read (RLY61): an answer that worked and is past the cap is read on to its end,
       * up to `scanBytes`, keeping its first `keepChars` characters, with every key and the head of
       * every text told to `scan`; the answer then says `cut`.
       */
      readonly keepFirst?:
        | {
            readonly scanBytes: number;
            readonly keepChars: number;
            readonly scan: JsonScan;
          }
        | undefined;
    }
  ): Promise<
    WireAnswer & {
      readonly retryAfterMs: number | undefined;
      /** Past the cap, only its first part was kept (`keepFirst`). */
      readonly cut?: boolean | undefined;
    }
  > {
    const url = new URL(`${composioBase}${path}`);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, value);
    }
    let response: Response;
    try {
      const headers = new Headers({
        "x-api-key": this.#key,
        accept: "application/json",
      });
      if (options.body !== undefined) {
        headers.set("content-type", "application/json");
      }
      response = await this.#fetch(url, {
        method,
        headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      });
    } catch (cause) {
      if (options.signal.aborted) throw cause;
      throw new VendorStatusError(
        appErrorCodes.unavailable,
        "The connection service did not answer.",
        { status: 0, reason: "unreachable", retryable: false }
      );
    }
    if (options.keepFirst !== undefined && response.ok) {
      const read = await readJsonKeepingFirst(response, {
        maxBytes: this.#maxAnswerBytes,
        ...options.keepFirst,
        tooLarge,
        noteBytes: options.noteBytes,
      }).catch((cause: unknown) => {
        if (cause instanceof AnswerTooLargeError || options.signal.aborted) {
          throw cause;
        }
        throw new VendorStatusError(
          appErrorCodes.unavailable,
          "The connection service did not answer.",
          { status: 0, reason: "unreachable", retryable: false }
        );
      });
      return {
        status: response.status,
        body: read.value,
        vendorCode: vendorCodeOf(read.value),
        vendorSlug: vendorSlugOf(read.value),
        retryAfterMs: retryAfterMs(response.headers),
        rateLimit: numberHeader(response.headers, "x-ratelimit-limit"),
        cut: read.cut,
      };
    }
    let text: string;
    try {
      text = await readAllText(
        response,
        this.#maxAnswerBytes,
        tooLarge,
        options.noteBytes
      );
    } catch (cause) {
      if (!(cause instanceof AnswerTooLargeError)) {
        if (options.signal.aborted) throw cause;
        throw new VendorStatusError(
          appErrorCodes.unavailable,
          "The connection service did not answer.",
          { status: 0, reason: "unreachable", retryable: false }
        );
      }
      if (response.status >= 200 && response.status < 300) throw cause;
      text = "";
    }
    const body = parsed(text);
    return {
      status: response.status,
      body,
      vendorCode: vendorCodeOf(body),
      vendorSlug: vendorSlugOf(body),
      retryAfterMs: retryAfterMs(response.headers),
      rateLimit: numberHeader(response.headers, "x-ratelimit-limit"),
    };
  }

  /** A request that must succeed: any other status throws its closed code. */
  async ok(
    method: "GET" | "POST" | "DELETE",
    path: string,
    options: {
      readonly body?: JsonValue | undefined;
      readonly query?: Readonly<Record<string, string | undefined>> | undefined;
      readonly signal: AbortSignal;
    }
  ): Promise<JsonValue | undefined> {
    const answer = await this.send(method, path, options);
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    throw refusalOf(answer, answer.retryAfterMs);
  }
}
