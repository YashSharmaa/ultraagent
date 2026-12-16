/**
 * The last check before a request leaves, and the first after one comes back. The US
 * processing claim rests on `inference_geo`, so it is proven on every request, and what
 * the vendor reports about where a call ran is read back. A request that fails throws
 * before the network is touched. What goes out is the checked body written afresh, never the
 * bytes it came in as, so a geography given twice cannot say "us" here and something else at
 * the vendor, and a body with a field the check could not read, such as one named `__proto__`,
 * does not go at all (decisions ORA11, LA1).
 */
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import { jsonObjectSchema } from "@core/control-plane/types";
import { cacheAsksIn, refusedCacheTier } from "@core/ports/llm-cache";
import { anthropicCacheTerms } from "./cache-terms";

/**
 * The cache tiers a body asks for (decision WVR9), from the bytes about to go: none but a tier our
 * zero-retention promise allows (`cacheTierVerdict`) is ever sent, whoever set it above.
 */
export function cacheTiersAskedOf(body: JsonValue): readonly string[] {
  const { ttls, retentions } = cacheAsksIn(body);
  return [
    ...ttls.map((ttl) => `anthropic-${ttl ?? "5m"}`),
    ...retentions.map((retention) => `anthropic-retention-${retention}`),
  ];
}

function assertCacheAllowed(body: JsonValue) {
  const refusedTier = refusedCacheTier(
    anthropicCacheTerms,
    cacheTiersAskedOf(body)
  );
  if (refusedTier !== undefined) {
    throw new PortError(
      "anthropic.cache_tier_refused",
      `Refused to ask for the "${refusedTier}" cache, which keeps a prompt longer than zero retention allows.`
    );
  }
}
import { PortError } from "@core/ports/common";
import { LlmUnavailableError } from "@core/ports/llm";

/** The only geography that keeps this adapter inside what its declaration says. */
export const inferenceGeo = "us";

function unreadable(): never {
  throw new PortError(
    "anthropic.unreadable_request",
    "Refused to send a request that could not be checked."
  );
}

/** The body as checked, and the same body written afresh: the only bytes that may go. */
function jsonBody(init: RequestInit | undefined) {
  const text = z.string().safeParse(init?.body);
  const raw: unknown = text.success ? JSON.parse(text.data) : undefined;
  const parsed = jsonObjectSchema.safeParse(raw);
  if (!parsed.success) unreadable();
  const sent = JSON.stringify(parsed.data);
  // A field the parse leaves out, such as one named `__proto__` at any depth, is one nobody
  // checked, so the body is refused rather than sent without it.
  if (sent !== JSON.stringify(raw)) unreadable();
  return { body: parsed.data, sent };
}

/** What may go, once every check has passed: the checked body, written afresh. */
function checkedBody(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined
) {
  const { pathname } = new URL(input instanceof Request ? input.url : input);
  if (!pathname.endsWith("/v1/messages")) {
    throw new PortError(
      "anthropic.unexpected_path",
      "Refused to send a request to an endpoint this adapter does not use."
    );
  }
  const { body, sent } = jsonBody(init);
  assertCacheAllowed(body);
  // `metadata.user_id` is how a framework passes along who is calling.
  if (body.metadata !== undefined && body.metadata !== null) {
    throw new PortError(
      "anthropic.identity_field",
      'Refused to send a request carrying "metadata".'
    );
  }
  if (body.inference_geo !== inferenceGeo) {
    throw new PortError(
      "anthropic.inference_geo_missing",
      `Refused to send a request without inference_geo "${inferenceGeo}".`
    );
  }
  return sent;
}

/** The fetch every request from this adapter goes through. */
export function guardedFetch(egress: typeof fetch): typeof fetch {
  return (input, init) => {
    let sent: string;
    try {
      sent = checkedBody(input, init);
    } catch (error) {
      return Promise.reject(
        error instanceof PortError
          ? error
          : new PortError(
              "anthropic.unreadable_request",
              "Refused to send a request that could not be checked."
            )
      );
    }
    return egress(input, { ...init, body: sent });
  };
}

const usageGeoSchema = z.looseObject({
  inference_geo: z.string().nullish(),
});

const reportedSchema = z.looseObject({
  usage: usageGeoSchema.optional(),
  message: z.looseObject({ usage: usageGeoSchema.optional() }).optional(),
});

/** Where the vendor says this ran, when it says. A different answer discards the output. */
export function assertRanWhereAsked(value: JsonValue) {
  const parsed = reportedSchema.safeParse(value);
  if (!parsed.success) return;
  const usage = parsed.data.message?.usage ?? parsed.data.usage;
  const geo = usage?.inference_geo;
  if (geo && geo !== inferenceGeo) {
    throw new PortError(
      "anthropic.inference_geo_mismatch",
      "The vendor reports this call ran outside the geography it was sent for."
    );
  }
}

const stopSchema = z.looseObject({
  stop_reason: z.string().nullish(),
  delta: z.looseObject({ stop_reason: z.string().nullish() }).optional(),
});

/**
 * The vendor's classifiers declined the request (`stop_reason: refusal`), in a stream's last delta
 * or a whole reply, and maybe part-way through one. Whatever came before it is thrown away, so a
 * reply never goes out half-written or empty, and the turn hears the honest line. It ends the
 * chain like any refusal: a request one vendor declined is never shopped around to another that
 * might say yes (architecture section 6; EQ61 records why the plan's "falls over" was not taken).
 */
export function assertNotRefused(value: JsonValue) {
  const parsed = stopSchema.safeParse(value);
  if (!parsed.success) return;
  const stop = parsed.data.delta?.stop_reason ?? parsed.data.stop_reason;
  if (stop === "refusal") throw new LlmUnavailableError("refused");
}
