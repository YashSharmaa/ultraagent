import { jsonObjectSchema } from "@core/control-plane/types";
import type { DataHandling } from "@core/control-plane/types";
import {
  noResponseReason,
  PortError,
  PortUnsupportedError,
} from "@core/ports/common";
import type { AdapterDeps, CallUsage, Ctl } from "@core/ports/common";
import { LlmUnavailableError } from "@core/ports/llm";
import type { DecideRequest, DecideResult, LlmPort } from "@core/ports/llm";
import {
  identityFields,
  saysOutOfCredit,
  systemOneRequest,
  systemOneResponseSchema,
  systemOneResult,
} from "./wire";

const endpoint = "https://api.typesafe.ai/v1/systemone";

/** What this waits for an answer when a route does not say. Past it, the next on the chain. */
const defaultAttemptMs = 1500;

/**
 * The last check before a request leaves: this one path, with nothing on it about who is asking,
 * and no redirect followed. A check that fails throws before the network is touched.
 */
function guarded(egress: typeof fetch) {
  return (url: string, init: RequestInit, bodyText: string) => {
    const body = jsonObjectSchema.safeParse(JSON.parse(bodyText)).data;
    for (const field of identityFields) {
      if (body?.[field] !== undefined) {
        throw new PortError(
          "typesafe.identity_field",
          `Refused to send a request carrying "${field}".`
        );
      }
    }
    return egress(url, { ...init, redirect: "error" });
  };
}

function requireKey(deps: AdapterDeps) {
  const key = deps.env.TYPESAFE_API_KEY;
  if (!key) {
    throw new PortError(
      "typesafe.missing_key",
      "TYPESAFE_API_KEY is not set.",
      { retryable: true }
    );
  }
  return key;
}

/** Why the next on the chain should get this, in closed terms. A failed call is never a no. */
async function failureOf(response: Response, carriesImage: boolean) {
  const said = await response.text().catch(() => "");
  if (response.status === 401 || response.status === 403) {
    return new LlmUnavailableError("auth");
  }
  if (response.status === 402 || saysOutOfCredit(said)) {
    return new LlmUnavailableError("billing");
  }
  if (response.status === 429) return new LlmUnavailableError("rate_limited");
  if (response.status >= 500) return new LlmUnavailableError("overloaded");
  // One refused picture fails the whole request, and another vendor may take it. Nothing here is
  // a verdict on what someone said, so it is not a refusal that ends a chain.
  return new LlmUnavailableError(
    carriesImage ? "image_refused" : "request_refused"
  );
}

export function createTypesafePort(
  _handling: DataHandling,
  deps: AdapterDeps
): LlmPort {
  const send = guarded(deps.fetch);

  async function decide(
    request: DecideRequest,
    ctl: Ctl
  ): Promise<DecideResult> {
    // Only what was written and measured for it. Anything else is for the next on the chain.
    if (!request.oneJudgment) {
      throw new PortUnsupportedError(
        "typesafe",
        "questions not written one judgment each"
      );
    }
    const spec = deps.routeFor(request.route, ctl.market);
    const key = requireKey(deps);
    const { body, text, headers, carriesImage } = await systemOneRequest({
      model: spec.model,
      messages: request.input,
      questions: request.oneJudgment,
    });
    const startedAt = deps.now();
    const account = (usage: Omit<CallUsage, "kind">) => {
      ctl.account?.({
        kind: "model",
        model: spec.model,
        route: request.route,
        attempt: "first",
        startedAt,
        endedAt: deps.now(),
        ...usage,
      });
    };
    const attempt = AbortSignal.timeout(spec.firstOutputMs ?? defaultAttemptMs);
    const signal = AbortSignal.any([ctl.signal, attempt]);
    let response: Response;
    try {
      response = await send(
        endpoint,
        {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, ...headers },
          body,
          signal,
        },
        text
      );
    } catch (cause) {
      if (cause instanceof PortError) throw cause;
      // Sent and not answered. Nobody here can say it was not billed, and they got nothing.
      account({ state: "abandoned", reason: noResponseReason });
      if (ctl.signal.aborted) throw cause;
      throw new LlmUnavailableError("no_response");
    }
    if (!response.ok) {
      account({ state: "abandoned", reason: noResponseReason });
      throw await failureOf(response, carriesImage);
    }
    let answered: ReturnType<typeof systemOneResponseSchema.parse>;
    try {
      answered = systemOneResponseSchema.parse(await response.json());
    } catch (cause) {
      account({ state: "abandoned", reason: noResponseReason });
      if (ctl.signal.aborted) throw cause;
      throw new LlmUnavailableError("unreadable");
    }
    account({
      state: "finished",
      model: answered.model,
      inputTokens: answered.usage.input_tokens,
      outputTokens: answered.usage.output_tokens,
    });
    // Thresholds were set on one version, and an answer from another means something else.
    if (answered.model !== spec.model) {
      throw new LlmUnavailableError("model_mismatch");
    }
    return systemOneResult(answered);
  }

  return {
    decide,
    complete: () =>
      Promise.reject(new PortUnsupportedError("typesafe", "writing text")),
    runtimeModel: () =>
      Promise.reject(new PortUnsupportedError("typesafe", "driving a turn")),
  };
}
