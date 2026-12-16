/**
 * The last check before a request leaves. Azure stores a Responses call unless told
 * not to, so `store: false` is proven here on every request, whatever any layer above
 * did, and a request that fails the check throws before the network is touched. What goes out
 * is the checked body written afresh, never the bytes it came in as, so a `store` or a model
 * given twice cannot say one thing here and another at the vendor, and a body with a field the
 * check could not read, such as one named `__proto__`, does not go at all (decisions ORA11, LA1).
 */
import { z } from "zod";
import type { DataHandling, JsonObject } from "@core/control-plane/types";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import { assertRequiredParams, PortError } from "@core/ports/common";
import { cacheAsksIn, refusedCacheTier } from "@core/ports/llm-cache";
import { azureOpenaiCacheTerms } from "./cache-terms";

/**
 * The cache tiers a body asks for (decision WVR9), from the bytes about to go: none but a tier our
 * zero-retention promise allows (`cacheTierVerdict`) is ever sent, whoever set it above.
 */
export function cacheTiersAskedOf(body: JsonValue): readonly string[] {
  const { ttls, retentions } = cacheAsksIn(body);
  return [
    ...ttls.map((ttl) => `azure-cache_control-${ttl ?? "default"}`),
    ...retentions.map((retention) =>
      retention === "in_memory"
        ? "azure-in-memory"
        : retention === "24h"
          ? "azure-extended"
          : `azure-${retention}`
    ),
  ];
}

function assertCacheAllowed(body: JsonValue) {
  const refusedTier = refusedCacheTier(
    azureOpenaiCacheTerms,
    cacheTiersAskedOf(body)
  );
  if (refusedTier !== undefined) {
    throw new PortError(
      "azure.cache_tier_refused",
      `Refused to ask for the "${refusedTier}" cache, which keeps a prompt longer than zero retention allows.`
    );
  }
}

/** Field names that identify a person. None of them leaves this adapter. */
const identityFields = ["safety_identifier", "user", "metadata"] as const;

function assertNoIdentity(body: JsonObject) {
  for (const field of identityFields) {
    if (body[field] !== undefined && body[field] !== null) {
      throw new PortError(
        "azure.identity_field",
        `Refused to send a request carrying "${field}".`
      );
    }
  }
}

function assertNoReasoningSummary(body: JsonObject) {
  const reasoning = jsonObjectSchema.safeParse(body.reasoning);
  const summary = reasoning.success ? reasoning.data.summary : undefined;
  if (summary !== undefined && summary !== null) {
    throw new PortError(
      "azure.reasoning_summary",
      "Refused to send a request asking for a reasoning summary."
    );
  }
}

function unreadable(): never {
  throw new PortError(
    "azure.unreadable_request",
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

function assertModelAllowed(
  body: JsonObject,
  refusal: (modelId: string) => string | undefined
) {
  const model = z.string().safeParse(body.model);
  const why = model.success ? refusal(model.data) : "no model named";
  if (why) throw new PortError("azure.model_outside_offering", why);
}

/** What may go, once every check has passed: the checked body, written afresh. */
function checkedBody(
  handling: DataHandling,
  refusal: (modelId: string) => string | undefined,
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined
) {
  const { pathname } = new URL(input instanceof Request ? input.url : input);
  if (!pathname.endsWith("/responses")) {
    throw new PortError(
      "azure.unexpected_path",
      "Refused to send a request to an endpoint this adapter does not use."
    );
  }
  const { body, sent } = jsonBody(init);
  assertNoIdentity(body);
  assertCacheAllowed(body);
  assertRequiredParams(handling, body);
  assertNoReasoningSummary(body);
  assertModelAllowed(body, refusal);
  return sent;
}

/** The fetch every request from this adapter goes through. */
export function guardedFetch(
  handling: DataHandling,
  egress: typeof fetch,
  refusal: (modelId: string) => string | undefined
): typeof fetch {
  return (input, init) => {
    let sent: string;
    try {
      sent = checkedBody(handling, refusal, input, init);
    } catch (error) {
      return Promise.reject(
        error instanceof PortError
          ? error
          : new PortError(
              "azure.unreadable_request",
              "Refused to send a request that could not be checked."
            )
      );
    }
    return egress(input, { ...init, body: sent });
  };
}
