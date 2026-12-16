/**
 * The last check before a request leaves. It is the model id and the Region together that
 * say where a call runs, so both are proven here, on the very URL about to be fetched, and
 * the account's retention mode is proven before any person's words go out with it. The body
 * arrives here already signed (SigV4 covers its bytes), so it cannot be written afresh as the
 * other guards do: it goes only if its bytes are exactly the checked body as JSON writes it. A
 * key given twice, a field the check could not read, such as one named `__proto__`, or any other
 * spelling another parser could read differently is refused (decisions ORA11, LA1).
 */
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import { jsonObjectSchema } from "@core/control-plane/types";
import { cacheAsksIn, refusedCacheTier } from "@core/ports/llm-cache";
import { bedrockAnthropicCacheTerms } from "./cache-terms";

/**
 * The cache tiers a body asks for (decision WVR9), from the bytes about to go: none but a tier our
 * zero-retention promise allows (`cacheTierVerdict`) is ever sent, whoever set it above.
 */
export function cacheTiersAskedOf(body: JsonValue): readonly string[] {
  const { ttls, retentions } = cacheAsksIn(body);
  return [
    ...ttls.map((ttl) => `bedrock-${ttl ?? "5m"}`),
    ...retentions.map((retention) => `bedrock-retention-${retention}`),
  ];
}

function assertCacheAllowed(body: JsonValue) {
  const refusedTier = refusedCacheTier(
    bedrockAnthropicCacheTerms,
    cacheTiersAskedOf(body)
  );
  if (refusedTier !== undefined) {
    throw new PortError(
      "bedrock.cache_tier_refused",
      `Refused to ask for the "${refusedTier}" cache, which keeps a prompt longer than zero retention allows.`
    );
  }
}
import { PortError } from "@core/ports/common";
import { modelRefusal } from "./offerings";
import type { BedrockOffering } from "./offerings";

const invokePath =
  /^\/model\/([^/]+)\/(?:invoke|invoke-with-response-stream)$/u;

function unreadable(): never {
  throw new PortError(
    "bedrock.unreadable_request",
    "Refused to send a request that could not be checked."
  );
}

/**
 * The body as checked, whose bytes are exactly that body as JSON writes it. The SDK writes every
 * body with `JSON.stringify`, so an ordinary one always is; one that is not could be read one way
 * here and another at the vendor.
 */
function jsonBody(init: RequestInit | undefined): JsonObject {
  const text = z.string().safeParse(init?.body);
  if (!text.success) unreadable();
  const parsed = jsonObjectSchema.safeParse(JSON.parse(text.data));
  if (!parsed.success || JSON.stringify(parsed.data) !== text.data) {
    unreadable();
  }
  return parsed.data;
}

function assertInsideOffering(
  url: URL,
  region: string,
  offering: BedrockOffering
) {
  if (url.hostname !== `bedrock-runtime.${region}.amazonaws.com`) {
    throw new PortError(
      "bedrock.unexpected_host",
      "Refused to send a request anywhere but this Region's runtime endpoint."
    );
  }
  const [, encoded] = invokePath.exec(url.pathname) ?? [];
  if (!encoded) {
    throw new PortError(
      "bedrock.unexpected_path",
      "Refused to send a request to an endpoint this adapter does not use."
    );
  }
  const why = modelRefusal(offering, decodeURIComponent(encoded));
  if (why) throw new PortError("bedrock.model_outside_offering", why);
}

/** The fetch every request from this adapter goes through. */
export function guardedFetch(options: {
  readonly region: string;
  readonly offering: BedrockOffering;
  readonly retentionVerified: () => Promise<void>;
  readonly egress: typeof fetch;
}): typeof fetch {
  return async (input, init) => {
    try {
      assertInsideOffering(
        new URL(input instanceof Request ? input.url : input),
        options.region,
        options.offering
      );
      const body = jsonBody(init);
      assertCacheAllowed(body);
      // `metadata.user_id` is how a framework passes along who is calling.
      if (body.metadata !== undefined && body.metadata !== null) {
        throw new PortError(
          "bedrock.identity_field",
          'Refused to send a request carrying "metadata".'
        );
      }
    } catch (error) {
      throw error instanceof PortError
        ? error
        : new PortError(
            "bedrock.unreadable_request",
            "Refused to send a request that could not be checked."
          );
    }
    await options.retentionVerified();
    return options.egress(input, init);
  };
}
