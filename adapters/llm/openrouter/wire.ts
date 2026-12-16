/**
 * The last check before a request leaves, and the first after an answer comes back (decisions ORA2,
 * ORA5 and ORA11). Zero data retention rests on OpenRouter's provider preferences, so they are
 * written here, on the very body about to be sent, from the declaration's required parameters, and
 * proven with `assertRequiredParams`, whatever any layer above did. A request that fails a check
 * throws before the network is touched: a path other than chat completions, a header this adapter
 * does not send, a body that cannot be read, provider preferences an upper layer already set, a
 * field that identifies a person or ties calls together, any other field this adapter does not
 * send, and a model off the allow-list. What goes out is the checked body written afresh, never
 * the bytes it came in as, so a key given twice cannot say one thing here and another there.
 *
 * Beside the declaration's preferences it writes the model's own routing (`routing.ts`, decision
 * LS6): the providers it is pinned to, the precisions it may be served at, and, on a call that
 * carries tools to a model whose endpoints do not all take them, `require_parameters`, so the tools
 * are never dropped on the way. A Claude call carries OpenRouter's automatic cache breakpoint at
 * the five-minute life (LS7). Every request asks for OpenRouter's routing metadata back, so the
 * provider that served each call, and any failover, can be counted against the pin (LS8).
 */
import { z } from "zod";
import type {
  DataHandling,
  JsonObject,
  JsonValue,
} from "@core/control-plane/types";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import {
  assertRequiredParams,
  PortError,
  withRequiredParams,
} from "@core/ports/common";
import { LlmUnavailableError } from "@core/ports/llm";
import { cacheAsksIn, refusedCacheTier } from "@core/ports/llm-cache";
import { openrouterCacheTerms } from "./cache-terms";
import type { Charges } from "./charges";
import { modelRefusal } from "./models";
import { providerSlugOf, routingFor, routingPreferences } from "./routing";
import type { ModelRouting } from "./routing";

/** Explicit, so no ambient variable can send these calls anywhere else. */
export const apiBase = "https://openrouter.ai/api/v1";
/** The one address a call goes to, as a URL writes it out. */
const chatUrl = new URL(`${apiBase}/chat/completions`).href;

/**
 * Fields that identify a person or tie calls together: OpenAI's three, and OpenRouter's own
 * `session_id` (its sticky routing key) and `trace` (passed on to observability destinations).
 */
const identityFields = [
  "user",
  "metadata",
  "safety_identifier",
  "session_id",
  "trace",
] as const;

/**
 * What a chat call from this adapter carries, and nothing else. A list of what is allowed, so a
 * field a future SDK adds, OpenRouter's `models` fallback list, its plugins and its prompt cache
 * key among them, cannot go out by default.
 */
const sendable: ReadonlySet<string> = new Set([
  "model",
  "messages",
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "stop",
  "seed",
  "response_format",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "stream",
  "stream_options",
  "reasoning_effort",
  "verbosity",
]);

/**
 * The headers a call from this adapter carries, and nothing else: the key, the body's type and the
 * SDK's name (decision ORA11). OpenRouter acts on others. `HTTP-Referer`, `X-OpenRouter-Title`,
 * the older `X-Title` and `X-OpenRouter-Categories` name an app in its public rankings,
 * `X-OpenRouter-Metadata` asks for its routing details back, `idempotency-key` ties one request to
 * another, and `x-anthropic-beta` turns on a vendor's beta features. A layer above or a future SDK
 * could add any of them, or one of its own that names a person, so none goes out.
 */
const sendableHeaders: ReadonlySet<string> = new Set([
  "authorization",
  "content-type",
  "user-agent",
]);

/**
 * The one header the guard adds itself: OpenRouter's routing metadata, which names the endpoint
 * that served a call and every attempt before it (decision LS8). It says nothing about a person and
 * changes nothing about where a call goes; a caller still may not set it.
 */
const metadataHeader = ["x-openrouter-metadata", "enabled"] as const;

/**
 * The cache breakpoint a Claude call carries: OpenRouter's automatic one, at Anthropic's five-minute
 * life. The hour-long life is a longer retention of a prompt's cache, and that is the founders'
 * call, so it is never sent (LS7).
 */
const fiveMinuteCache = { type: "ephemeral", ttl: "5m" } as const;

/**
 * The cache tiers a body asks for (decision WVR9), from the bytes about to go: the serving
 * provider's in-memory cache, by default or at the five minutes, and nothing longer.
 */
export function cacheTiersAskedOf(body: JsonValue): readonly string[] {
  const { ttls, retentions } = cacheAsksIn(body);
  return [
    ...ttls.map((ttl) =>
      ttl === undefined || ttl === "5m"
        ? "openrouter-provider-in-memory"
        : `openrouter-${ttl}`
    ),
    ...retentions.map((retention) =>
      retention === "in_memory"
        ? "openrouter-provider-in-memory"
        : `openrouter-retention-${retention}`
    ),
  ];
}

function refused(code: string, message: string): never {
  throw new PortError(`openrouter.${code}`, message);
}

/** Header names only, never their values, which hold the key. */
function assertOnlySendableHeaders(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined
) {
  const names = new Set([
    ...(input instanceof Request ? input.headers.keys() : []),
    ...new Headers(init?.headers).keys(),
  ]);
  const extra = [...names].filter((name) => !sendableHeaders.has(name));
  if (extra.length > 0) {
    refused(
      "unexpected_header",
      `Refused to send a request carrying ${extra.map((name) => `"${name}"`).join(", ")}, which this adapter never sends.`
    );
  }
}

function jsonBody(init: RequestInit | undefined): JsonObject {
  const text = z.string().safeParse(init?.body);
  const raw: unknown = text.success ? JSON.parse(text.data) : undefined;
  const parsed = jsonObjectSchema.safeParse(raw);
  // A field the parse leaves out, such as one named `__proto__`, is one nobody checked.
  if (
    !parsed.success ||
    !(raw instanceof Object) ||
    Object.keys(raw).length !== Object.keys(parsed.data).length
  ) {
    refused(
      "unreadable_request",
      "Refused to send a request that could not be checked."
    );
  }
  return parsed.data;
}

function assertChatEndpoint(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined
) {
  const url = new URL(input instanceof Request ? input.url : input);
  // The whole address, so another host, port, path, query, fragment or a name and password in it
  // does not pass.
  if (
    url.href !== chatUrl ||
    (init?.method ?? "GET").toUpperCase() !== "POST"
  ) {
    refused(
      "unexpected_path",
      "Refused to send a request anywhere but OpenRouter's chat completions endpoint."
    );
  }
}

function assertOnlySendable(body: JsonObject) {
  // Routing is this adapter's alone: its preferences are the declaration's, written below.
  if (body.provider !== undefined) {
    refused(
      "provider_preset",
      'Refused to send a request whose "provider" preferences were set above the wire guard.'
    );
  }
  for (const field of identityFields) {
    if (body[field] !== undefined && body[field] !== null) {
      refused(
        "identity_field",
        `Refused to send a request carrying "${field}".`
      );
    }
  }
  const extra = Object.keys(body).filter((field) => !sendable.has(field));
  if (extra.length > 0) {
    refused(
      "unexpected_field",
      `Refused to send a request carrying ${extra.map((field) => `"${field}"`).join(", ")}, which this adapter never sends.`
    );
  }
}

function allowedModel(body: JsonObject) {
  const model = z.string().safeParse(body.model);
  if (!model.success) {
    refused("unreadable_request", "Refused to send a request with no model.");
  }
  const why = modelRefusal(model.data);
  if (why !== undefined) refused("model_refused", why);
  return model.data;
}

/**
 * No endpoint that keeps nothing serves this model today (decision ORA5). It names the model, and
 * this model is never tried again on the call. Since the founder's fallback design (decision BM3)
 * it is this model's failure alone: the route's next model on OpenRouter is tried, and when every
 * one fails, the vendor behind it in the cell answers, and the founders hear why (AL22). An eval
 * that measured this model counts such a call as fallen back (LS9).
 */
class NoPrivateEndpointError extends LlmUnavailableError {
  constructor(model: string) {
    super("no_private_endpoint", { modelOnly: true });
    this.name = "NoPrivateEndpointError";
    this.message = `No zero-retention endpoint on OpenRouter serves "${model}" right now, so nothing was sent to it. Choose another model, or check the account's privacy settings.`;
  }
}

/**
 * No endpoint inside this model's pin takes every parameter the call carries, or none inside the
 * pin is up (decision LS6). It names the model, and nothing outside the pin ever answers as this
 * model: as with a model nothing private serves, the route's next model is tried, then the vendor
 * behind it (decision BM3).
 */
class NoRoutedEndpointError extends LlmUnavailableError {
  constructor(model: string) {
    super("no_routed_endpoint", { modelOnly: true });
    this.name = "NoRoutedEndpointError";
    this.message = `No endpoint OpenRouter may use for "${model}" takes this call as it was sent: its pinned providers, its precisions or the parameters the call carries. Nothing answered as this model.`;
  }
}

/**
 * OpenRouter no longer lists this model: it says so with a 400, "<id> is not a valid model ID",
 * which the route would otherwise read as a request of ours it refused, ending the turn with an
 * error (decision ORF5). It is this model's failure alone, unbilled, so the route's next model is
 * tried and then the vendor behind it in the cell, which may still serve the same model.
 */
class ModelNotListedError extends LlmUnavailableError {
  constructor(model: string) {
    super("model_not_found", { modelOnly: true });
    this.name = "ModelNotListedError";
    this.message = `OpenRouter does not list "${model}" any more, so nothing answered as it there.`;
  }
}

/** OpenRouter's words for a model id it does not list (read 2026-11-17, with a made-up id). */
const notListed = /is not a valid model id/iu;

/**
 * The answer names a model other than the one asked for, or a provider outside the model's pin
 * (decision ORV2). The request already went, so nothing is saved by refusing it, but nothing it says
 * is used either: the person is promised the model the route names, served where its pin allows. It
 * is this model's failure alone, before any of the answer reaches anyone, so the vendor behind it in
 * the cell answers, and AL22 says why. Only the names are kept, never what the answer said.
 */
class NotAsAskedError extends LlmUnavailableError {
  constructor(reason: "model_mismatch" | "outside_pin", model: string) {
    super(reason, { modelOnly: true });
    this.name = "NotAsAskedError";
    this.message =
      reason === "model_mismatch"
        ? `OpenRouter answered "${model}" as another model, so the answer was not used.`
        : `OpenRouter answered "${model}" from a provider outside its pin, so the answer was not used.`;
  }
}

/** A dated snapshot's suffix: `-20261026`. */
const datedSnapshot = /^-(?<date>\d{8})$/u;
/** An id that already names a snapshot's month and day, such as DeepSeek's `-0813`. */
const monthDay = /-(?<monthDay>\d{4})$/u;

/**
 * Whether an answer's model is the one asked for: the same id, or its own dated snapshot, which is
 * how OpenRouter names a model's canonical slug (its public model list, read 2026-11-17: every
 * allow-listed model's canonical slug is its id with `-YYYYMMDD`, and an id ending in `-MMDD` has
 * that day in its year). Terra answered live with its plain id, the same day (ORV2).
 */
export function servedAsAsked(asked: string, served: string) {
  if (served === asked) return true;
  const day = monthDay.exec(asked)?.groups?.monthDay;
  const stem = day === undefined ? asked : asked.slice(0, -"-0000".length);
  if (!served.startsWith(stem)) return false;
  const date = datedSnapshot.exec(served.slice(stem.length))?.groups?.date;
  return date !== undefined && (day === undefined || date.endsWith(day));
}

const servedSchema = z.looseObject({
  model: z.string().optional(),
  provider: z.string().optional(),
});

/**
 * Refuses an answer, or a stream's chunk, that names another model or a provider outside the pin,
 * read by the route before any of it is used (`verifyChunk`, `verifyBody`): a stream's first chunk
 * names both, so a wrong one fails the attempt before its first word. A field the answer leaves out
 * proves nothing either way and is counted as unnamed (LS8); OpenRouter pins the call to these
 * providers itself, so this is the second line, against a positive breach.
 */
export function assertServedAsAsked(
  value: JsonValue,
  asked: string,
  pinned: readonly string[]
) {
  const parsed = servedSchema.safeParse(value);
  if (!parsed.success) return;
  const { model, provider } = parsed.data;
  if (model !== undefined && !servedAsAsked(asked, model)) {
    throw new NotAsAskedError("model_mismatch", asked);
  }
  if (provider === undefined || pinned.length === 0) return;
  const slug = providerSlugOf(provider);
  if (slug === undefined || !pinned.includes(slug)) {
    throw new NotAsAskedError("outside_pin", asked);
  }
}

/**
 * Its router found no endpoint inside the call's own routing: "No endpoints found that can handle
 * the requested parameters", or none among the allowed providers or precisions.
 */
const noEndpointForRouting =
  /requested parameters|support all (?:the )?parameters|allowed providers|provider preferences|quantization/iu;

const errorSchema = z.looseObject({
  error: z.looseObject({ message: z.string().optional() }),
});

function messageOf(said: string) {
  try {
    const parsed = errorSchema.safeParse(JSON.parse(said));
    return parsed.success ? (parsed.data.error.message ?? "") : "";
  } catch {
    return "";
  }
}

/** What OpenRouter says when an account or a key has nothing left. See `llm.billing`. */
const outOfCredit =
  /insufficient credits|more credits|credit limit|key limit exceeded|spend limit/iu;

export const saysOutOfCredit = (responseBody: string) =>
  outOfCredit.test(responseBody);

/**
 * Its router found no endpoint for this model inside the account's data policy: "No endpoints
 * available matching your guardrail restrictions and data policy", or the older "No endpoints
 * found matching your data policy".
 */
const noEndpointForPolicy =
  /data policy|zero[ -]data[ -]retention|settings\/privacy/iu;

/**
 * A 403 that is a decision about the request, not about the key: its moderation ("requires
 * moderation on ... Your input was flagged for ...") or a guardrail ("Request blocked: ...").
 */
const declined = /requires moderation|\bwas flagged\b|^request blocked/iu;

/** Thrown in place of a failed answer. Only the error's own message is read, and none is kept. */
async function failureOf(response: Response, model: string) {
  const said = await response
    .clone()
    .text()
    .catch(() => "");
  const message = messageOf(said);
  switch (response.status) {
    case 401:
      return new LlmUnavailableError("auth");
    case 402:
      return new LlmUnavailableError("billing");
    case 403:
      if (declined.test(message)) return new LlmUnavailableError("refused");
      return new LlmUnavailableError(
        saysOutOfCredit(message) ? "billing" : "auth"
      );
    case 400:
      if (notListed.test(message)) return new ModelNotListedError(model);
      return saysOutOfCredit(message)
        ? new LlmUnavailableError("billing")
        : undefined;
    case 429:
      return saysOutOfCredit(message)
        ? new LlmUnavailableError("billing")
        : undefined;
    case 404:
    case 503:
      if (noEndpointForPolicy.test(message)) {
        return new NoPrivateEndpointError(model);
      }
      return noEndpointForRouting.test(message)
        ? new NoRoutedEndpointError(model)
        : undefined;
    default:
      return undefined;
  }
}

/**
 * OpenRouter's word, inside an answer it had already begun with a 200, that the provider serving it
 * failed: its documented mid-stream error, an `error` beside the chunk and `finish_reason: "error"`.
 * The SDK reads such a chunk as an ordinary end, so a reply held to its end would go out cut short as
 * if whole, and nothing would try again. It is a provider that failed, which OpenRouter says with a
 * 502 before a stream begins, so the route reads it as that: one more try, then the route's next
 * model, then the vendor behind it in the cell (decision BV3). Nothing OpenRouter said is kept.
 */
class MidStreamFailure extends Error {
  /** How OpenRouter says a provider failed when it can still say it with a status. */
  readonly statusCode = 502;

  constructor() {
    super(
      "OpenRouter said the provider failed after its answer began, so none of it is used."
    );
    this.name = "MidStreamFailure";
  }
}

const endedInErrorSchema = z.looseObject({
  error: z.unknown().optional(),
  choices: z
    .array(z.looseObject({ finish_reason: z.unknown().optional() }))
    .optional(),
});

/** An answer or a stream's chunk that says it failed, which is refused rather than used (BV3). */
export function assertNotFailedMidStream(value: JsonValue) {
  const parsed = endedInErrorSchema.safeParse(value);
  if (!parsed.success) return;
  const { error, choices = [] } = parsed.data;
  if (
    (error !== undefined && error !== null) ||
    choices.some((choice) => choice.finish_reason === "error")
  ) {
    throw new MidStreamFailure();
  }
}

/** Whether a call carries tools a model could call. */
function carriesTools(body: JsonObject) {
  return Array.isArray(body.tools) && body.tools.length > 0;
}

/**
 * With `require_parameters`, one parameter no pinned endpoint takes leaves no endpoint at all, so
 * such a call is refused here, naming the parameter, and never sent to fail there.
 */
function assertEveryParameterTaken(
  body: JsonObject,
  routed: ModelRouting,
  model: string
) {
  const never = routed.neverTakes.filter(
    (parameter) => body[parameter] !== undefined && body[parameter] !== null
  );
  if (never.length > 0) {
    refused(
      "parameter_never_taken",
      `Refused to send "${model}" a call carrying ${never.map((name) => `"${name}"`).join(", ")}, which no endpoint it is pinned to takes.`
    );
  }
}

/**
 * The declaration's preferences, proven exactly as the declaration states them, with nothing beside
 * them but this model's own routing: the pin, the precisions and `require_parameters`, each as the
 * routing table gives it. Proven on the body about to go.
 */
function assertPreferences(
  handling: DataHandling,
  sent: JsonObject,
  routing: JsonObject
) {
  const provider = jsonObjectSchema.safeParse(sent.provider);
  if (!provider.success) {
    refused("unreadable_request", "Refused to send a request with no routing.");
  }
  const routingKeys = new Set(Object.keys(routing));
  const declared = Object.fromEntries(
    Object.entries(provider.data).filter(([key]) => !routingKeys.has(key))
  );
  assertRequiredParams(handling, { ...sent, provider: declared });
  for (const [key, value] of Object.entries(routing)) {
    if (JSON.stringify(provider.data[key]) !== JSON.stringify(value)) {
      refused(
        "provider_preset",
        `Refused to send a request whose "${key}" routing is not this model's.`
      );
    }
  }
}

/** The body that may go, with the declaration's preferences on it, or the reason it may not. */
function checkedRequest(
  handling: DataHandling,
  target: Parameters<typeof fetch>[0],
  init: RequestInit | undefined
) {
  try {
    assertChatEndpoint(target, init);
    assertOnlySendableHeaders(target, init);
    const body = jsonBody(init);
    assertOnlySendable(body);
    const model = allowedModel(body);
    // Every allowed model is pinned (a test holds the two lists together); one that is not is
    // never sent.
    const routed = routingFor(model);
    if (routed === undefined) {
      refused("model_refused", `"${model}" has no routing, so it is not sent.`);
    }
    const routing = routingPreferences(routed, { tools: carriesTools(body) });
    if (routing.takenWhole) assertEveryParameterTaken(body, routed, model);
    // The declaration's preferences, on every request: zero-retention endpoints only, and no
    // endpoint that collects what it is sent. Proven as the declaration states them first.
    const declared = withRequiredParams(handling, body);
    assertRequiredParams(handling, declared);
    // Then the model's own routing beside them, and Claude's five-minute breakpoint, and the
    // whole proven again on the bytes about to go.
    const withRouting = {
      ...declared,
      provider: {
        ...jsonObjectSchema.parse(declared.provider),
        ...routing.preferences,
      },
    };
    const sent = jsonObjectSchema.parse(
      routed.cachesWhenAsked === true
        ? { ...withRouting, cache_control: fiveMinuteCache }
        : withRouting
    );
    assertPreferences(
      handling,
      sent,
      jsonObjectSchema.parse(routing.preferences)
    );
    const refusedTier = refusedCacheTier(
      openrouterCacheTerms,
      cacheTiersAskedOf(sent)
    );
    if (refusedTier !== undefined) {
      refused(
        "cache_tier_refused",
        `Refused to ask for the "${refusedTier}" cache, which keeps a prompt longer than zero retention allows.`
      );
    }
    return {
      body: JSON.stringify(sent),
      model,
      stream: sent.stream === true,
      pinned: routed.only,
    };
  } catch (error) {
    throw error instanceof PortError
      ? error
      : new PortError(
          "openrouter.unreadable_request",
          "Refused to send a request that could not be checked."
        );
  }
}

/** A whole answer, read on a copy for what it cost. Anything unreadable says no cost. */
async function answerOf(response: Response) {
  const text = await response
    .clone()
    .text()
    .catch(() => "");
  try {
    const parsed = jsonValueSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The fetch every request from this adapter goes through. */
export function guardedFetch(input: {
  readonly handling: DataHandling;
  readonly egress: typeof fetch;
  readonly charges: Charges;
}): typeof fetch {
  const { handling, egress, charges } = input;
  return async (target, init) => {
    const checked = checkedRequest(handling, target, init);
    // The caller's headers, checked above, and the routing metadata the guard asks for itself.
    const headers = new Headers(init?.headers);
    headers.set(...metadataHeader);
    // No redirect is followed: one would carry the checked body to an address nobody checked.
    const response = await egress(target, {
      ...init,
      headers,
      body: checked.body,
      redirect: "error",
    });
    if (!response.ok) {
      const failure = await failureOf(response, checked.model);
      if (failure) throw failure;
      return response;
    }
    // What the call cost, read before the SDK reports its usage: from a whole answer here, and from
    // a stream's last chunk as it passes.
    if (checked.stream) {
      return response.body === null
        ? response
        : new Response(charges.watch(response.body, checked.pinned), {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
    }
    const answer = await answerOf(response);
    if (answer !== undefined) charges.note(answer, checked.pinned);
    return response;
  };
}
