/**
 * A stop on what a run that calls a real model can spend, because each one spends the same credit
 * a real conversation depends on. It says up front what a run should cost, counts what vendors say
 * each call used, and past the limit nothing else goes out: an in-process call throws, and the
 * proxy in front of a test server answers as if the credit had run out, so a run ends fast and
 * cheap rather than going on. `insufficient_quota` from a vendor stops it the same way, because
 * nothing more can come of trying. A key a vendor refuses (401) is a key problem, not credit: it
 * is said as "key refused", and only that vendor's calls stop, each answered with the vendor's own
 * 401 rather than a made-up quota error (decision RC9). It prints what was spent however the run
 * ends.
 *
 * `LIVE_BUDGET_USD` sets the limit, 3 by default. A budget of its own names another variable and
 * default, as a lane's guard does (`GUARD_BUDGET_USD`, decision LHG4). A price nobody has is
 * charged at the dearest model's, because a budget that errs should not err low. It only ever
 * reads made-up content.
 */
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { processEnvironment } from "../../shared/environment/process.ts";

const defaultLimitUsd = 3;
/** The dearest model on the list we run, for a call whose model nobody could read. */
const unknownModel = "gpt-6-astra";
/** The most a whole transcription or hosted search has cost here, per second or per call. */
const audioUsdPerSecond = 0.0002;
const searchUsdPerCall = 0.01;

export class LiveBudgetReached extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LiveBudgetReached";
  }
}

export interface ModelUsage {
  readonly model?: string | undefined;
  readonly inputTokens?: number | undefined;
  readonly cachedTokens?: number | undefined;
  /**
   * Tokens the call wrote to the vendor's cache, priced at the write rate as the ledger does (H-1).
   * Left out, they were priced as plain input, and the budget read 0.68 of the ledger.
   */
  readonly cacheWriteTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  /** What the vendor said the call cost, in dollars, where it says (OpenRouter does). */
  readonly reportedUsd?: number | undefined;
}

/** Who prices a model: Jev's, one of OpenRouter's `family/model` ids, or OpenAI's. */
function priceListFor(model: string | undefined) {
  if (model?.startsWith("jev-")) return "typesafe";
  return model?.includes("/") ? "openrouter" : "openai";
}

export interface LiveBudget {
  readonly limitUsd: number;
  spentUsd(): number;
  /** Past the limit, or the vendor has said the credit is gone. Nothing else should go out. */
  reached(): boolean;
  /** What a vendor said a call used. */
  note(usage: ModelUsage): void;
  /** What something cost that is not billed by the token. */
  noteUsd(usd: number): void;
  /** The vendor said the credit is gone. */
  noteQuotaGone(): void;
  /** A vendor refused the key: nothing more goes to that host, and the rest carry on. */
  noteKeyRefused(host: string, code?: string): void;
  /** The hosts that refused the key, each with the code it gave. */
  refusedKeys(): ReadonlyMap<string, string>;
  /** The same fetch, counted and stopped. For a model called in this process. */
  guard(send: typeof fetch): typeof fetch;
  /**
   * The same again for a proxy in front of a test server. Past the limit it answers as a vendor
   * does when the credit has run out, so what is under test ends its turns fast and spends nothing.
   */
  asVendor(send: typeof fetch): typeof fetch;
  /** What was spent, in one line, which is also printed when the process ends. */
  summary(): string;
}

/**
 * The price the running code would write down itself. See the adapter's own definition. Where the
 * vendor said what the call cost, the dearer of the two, so the stop never errs low (ORA4).
 */
function priceOf(usage: ModelUsage) {
  const price = (model: string | undefined) =>
    adapterRegistry
      .find(({ id }) => id === priceListFor(model))
      ?.pricing?.({
        kind: "model",
        state: "finished",
        model,
        inputTokens: usage.inputTokens ?? 0,
        cachedInputTokens: usage.cachedTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        outputTokens: usage.outputTokens ?? 0,
      });
  const listed = (price(usage.model) ?? price(unknownModel) ?? 0) / 1_000_000;
  return Math.max(listed, usage.reportedUsd ?? 0);
}

/**
 * The limit a run may spend. An explicit 0 is a limit of nothing, so a run told to spend nothing
 * makes no call (decision BX5); nothing set, or nothing readable, is the default.
 */
function limitFrom(raw: string | undefined, fallback: number) {
  const limit = Number(raw);
  return raw !== undefined &&
    raw.trim() !== "" &&
    Number.isFinite(limit) &&
    limit >= 0
    ? limit
    : fallback;
}

/** The numbers a vendor reports, wherever in the answer they are, from its last bytes. */
export function usageIn(tail: string): ModelUsage {
  const last = (pattern: RegExp) => {
    const value = [...tail.matchAll(pattern)].at(-1)?.[1];
    return value === undefined ? undefined : Number(value);
  };
  // Responses name them input and output, chat completions prompt and completion.
  return {
    inputTokens: last(/"(?:input|prompt)_tokens":\s*(\d+)/gu),
    cachedTokens: last(/"cached_tokens":\s*(\d+)/gu),
    cacheWriteTokens: last(/"cache_write_tokens":\s*(\d+)/gu),
    outputTokens: last(/"(?:output|completion)_tokens":\s*(\d+)/gu),
    reportedUsd: last(/"cost":\s*(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/gu),
  };
}

const quotaGone = /insufficient_quota|billing_hard_limit|credit_balance/u;

/** What the proxy answers once a run has spent what it may. A vendor's own words for it. */
const budgetReachedBody = JSON.stringify({
  error: {
    message: "This test run reached its budget.",
    type: "insufficient_quota",
    code: "insufficient_quota",
  },
});

/** What a host that refused the key answers from then on: the vendor's own refusal, sent nowhere. */
function keyRefusedBody(host: string, code: string) {
  return JSON.stringify({
    error: {
      message: `${host} refused the key earlier in this test run (${code}).`,
      type: "invalid_request_error",
      code,
    },
  });
}

function hostOf(target: Parameters<typeof fetch>[0]) {
  const url = target instanceof Request ? target.url : target.toString();
  try {
    return new URL(url).host;
  } catch {
    // Not an address, so no host to stop.
    return "";
  }
}

const namedModel = z.looseObject({ model: z.string() });

function modelIn(body: BodyInit | null | undefined) {
  const text = z
    .string()
    .safeParse(
      body instanceof Uint8Array ? new TextDecoder().decode(body) : body
    );
  if (!text.success) return undefined;
  try {
    const parsed = namedModel.safeParse(JSON.parse(text.data));
    return parsed.success ? parsed.data.model : undefined;
  } catch {
    // Not JSON, so no model to read.
    return undefined;
  }
}

export function startLiveBudget(input: {
  /** What this run is called, in what it prints. */
  readonly label: string;
  /** About what it should cost. A run that expects to go over stops before it starts. */
  readonly estimateUsd: number;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** The variable that sets the limit, and the limit when it is unset: `LIVE_BUDGET_USD` and 3. */
  readonly limitName?: string | undefined;
  readonly defaultLimitUsd?: number | undefined;
  readonly print?: ((line: string) => void) | undefined;
}): LiveBudget {
  const print =
    input.print ??
    ((line: string) => {
      process.stdout.write(`${line}\n`);
    });
  const limitName = input.limitName ?? "LIVE_BUDGET_USD";
  const limitUsd = limitFrom(
    (input.env ?? processEnvironment())[limitName],
    input.defaultLimitUsd ?? defaultLimitUsd
  );
  if (input.estimateUsd > limitUsd) {
    throw new LiveBudgetReached(
      `${input.label}: this should cost about $${input.estimateUsd.toFixed(2)}, over the $${limitUsd.toFixed(2)} limit. Set ${limitName} to go ahead.`
    );
  }
  print(
    `live budget: ${input.label} should cost about $${input.estimateUsd.toFixed(2)}, and stops at $${limitUsd.toFixed(2)}`
  );
  let spent = 0;
  let calls = 0;
  let quota = false;
  let announced = false;
  const refused = new Map<string, string>();
  const reached = () => quota || spent >= limitUsd;
  const announce = () => {
    if (announced || !reached()) return;
    announced = true;
    print(
      quota
        ? `live budget: ${input.label} stopped, because the vendor says the credit is gone. No more live calls.`
        : `live budget: ${input.label} reached $${limitUsd.toFixed(2)}. No more live calls.`
    );
  };
  const refusedText = () =>
    [...refused].map(([host, code]) => `${host} (${code})`).join(", ");
  const summary = () =>
    `live budget: ${input.label} spent about $${spent.toFixed(4)} of $${limitUsd.toFixed(2)} on ${String(calls)} calls${quota ? ", and the vendor says the credit is gone" : ""}${refused.size > 0 ? `, and the key was refused by ${refusedText()}` : ""}`;
  process.once("exit", () => {
    print(summary());
    if ((reached() || refused.size > 0) && !process.exitCode) {
      process.exitCode = 3;
    }
  });
  /** A host that refused the key gets nothing more, and hears its own refusal back. */
  const refusal = (target: Parameters<typeof fetch>[0]) => {
    const host = hostOf(target);
    const code = refused.get(host);
    return code === undefined
      ? undefined
      : new Response(keyRefusedBody(host, code), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
  };
  /** Read off a copy, on its own time, so a stream reaches whoever asked as it came. */
  const counted = (
    response: Response,
    target: Parameters<typeof fetch>[0],
    init: Parameters<typeof fetch>[1]
  ) => {
    const model = modelIn(init?.body);
    const url = target instanceof Request ? target.url : target.toString();
    void response
      .clone()
      .text()
      .then((text) => {
        if (response.status === 401) {
          const code = /"code":\s*"([^"]+)"/u.exec(text)?.[1] ?? "unauthorized";
          budget.noteKeyRefused(hostOf(url), code);
          return undefined;
        }
        if (response.status === 429 || response.status === 402) {
          if (quotaGone.test(text)) budget.noteQuotaGone();
          return undefined;
        }
        if (!response.ok) return undefined;
        const seconds = /"seconds":\s*([\d.]+)/u.exec(text)?.[1];
        if (seconds !== undefined) {
          budget.noteUsd(Number(seconds) * audioUsdPerSecond);
        } else if (/search/u.test(new URL(url).hostname)) {
          budget.noteUsd(searchUsdPerCall);
        } else {
          // A picture goes as a form, and its answer says who answered.
          const answeredBy = /"model":\s*"([^"]+)"/u.exec(text)?.[1];
          budget.note({
            model: model ?? answeredBy,
            ...usageIn(text.slice(-8000)),
          });
        }
        return undefined;
      })
      .catch(() => undefined);
    return response;
  };
  const budget: LiveBudget = {
    limitUsd,
    spentUsd: () => spent,
    reached,
    note(usage) {
      spent += priceOf(usage);
      calls += 1;
      announce();
    },
    noteUsd(usd) {
      spent += usd;
      calls += 1;
      announce();
    },
    noteQuotaGone() {
      quota = true;
      announce();
    },
    noteKeyRefused(host, code = "unauthorized") {
      if (refused.has(host)) return;
      refused.set(host, code);
      print(
        `live budget: ${input.label}: key refused by ${host || "the vendor"} (401 ${code}), a key problem, not credit. No more calls to ${host || "it"}; other vendors carry on.`
      );
    },
    refusedKeys: () => refused,
    guard: (send) => async (target, init) => {
      if (reached()) throw new LiveBudgetReached(summary());
      const refusedAlready = refusal(target);
      if (refusedAlready) return refusedAlready;
      return counted(await send(target, init), target, init);
    },
    asVendor: (send) => async (target, init) => {
      const refusedAlready = refusal(target);
      if (refusedAlready) return refusedAlready;
      if (reached()) {
        return new Response(budgetReachedBody, {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      }
      return counted(await send(target, init), target, init);
    },
    summary,
  };
  return budget;
}
