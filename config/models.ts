/**
 * The model routes every market's stacks are built from: each route's model, reasoning tier, output
 * cap, context window, fallbacks and time limits, per vendor and region, and which vendor answers
 * each family of quick questions. Read into `config/control-plane.ts`, beside `config/tools.ts` and
 * `config/copy.ts`, so that file stays under its cap (rule 4.0 of the master plan, as WX2 moved the
 * tools table and XA2 the copy; decision XI3). Every value is as it was there: only where it is
 * written moved. A market still switches one model with `overrides` in its own block.
 */
import type { LlmRouteSpec, LlmRouteTable } from "@core/control-plane/types";
import { chatOutputCaps, routeDeadlines, routeHedges } from "./settings";

/**
 * Routes from a route table. `compaction` and `memory` are not
 * in that table: they are invisible work, so they follow its rule to keep Luna
 * for invisible work. Context windows are explicit because framework capability
 * tables are hard-coded by model name.
 */
export const openaiRoutes: LlmRouteTable = {
  triage: { model: "gpt-6-luna" },
  reply: {
    ...chatOutputCaps.reply,
    model: "gpt-6.1-terra",
    // `low`, where it was `none` (SXS4-1, fix 8 of the 2026-11-26 acceptance run): on the battery's
    // 40 cases spread over its groups, 0 critical where `none` had 1 and the total within noise,
    // first words at p90 1.99 s where they were 1.56 s, inside the gate's 2 s, and about 10 more
    // tokens and $0.00003 a reply (`pnpm eval:eq-gate --reasoning ... --battery-only`).
    reasoning: "low",
    verbosity: "low",
    toolChoice: "none",
    listTools: false,
    contextWindowTokens: 1_050_000,
    fallbacks: ["gpt-6-luna"],
    ...routeDeadlines.reply,
    // The healthy first-byte p99: 99% of 756 calls had a first byte by 2.5 s, and what hung never
    // got one (F7). A second copy past it, metered as `hedge` (HEDGE, decision SS3); re-set from
    // `model.headers_ms` on each cell's own healthy p99.
    hedgeAfterMs: routeHedges.reply,
  },
  coordinator: {
    ...chatOutputCaps.coordinator,
    model: "gpt-6.1-terra",
    reasoning: "low",
    verbosity: "low",
    contextWindowTokens: 1_050_000,
    fallbacks: ["gpt-6.2-sol"],
    ...routeDeadlines.coordinator,
    hedgeAfterMs: routeHedges.coordinator,
  },
  // The newest large model, with the one before it behind, so a slow or failed call degrades to
  // a Sol and never to Terra, which reads statement tables worse (LO2). The statement table reader
  // follows this route (LO7). 6.2 Astra was here for one release (L13a) and came off (LL12): at
  // four times the price it ran research jobs out of their own budgets, which were sized for Sol,
  // and took 68 to 85 s on document work that took 12 to 24 s. It goes back on a job of its own
  // once that job's budget is sized for it.
  deep: {
    model: "gpt-6.2-sol",
    reasoning: "low",
    contextWindowTokens: 1_050_000,
    fallbacks: ["gpt-6.1-sol"],
    ...routeDeadlines.deep,
    // A hung call here waited out its 60 s. F7's safe value on Terra until this route's own
    // first-byte p99 is counted (orchestration area 7; SS3).
    hedgeAfterMs: routeHedges.deep,
  },
  browserWorker: {
    model: "gpt-6.1-terra",
    reasoning: "low",
    contextWindowTokens: 1_050_000,
    // No step-up: nothing acts on `escalateTo` (CA7), so this route never moved to Astra (K17a, KR1).
    // The coordinator's two lines: a hung call spent half an ordinary run's 90 s, and nothing was
    // behind it (browser-agent item 2; SS3).
    fallbacks: ["gpt-6.2-sol"],
    ...routeDeadlines.browserWorker,
    hedgeAfterMs: routeHedges.browserWorker,
  },
  vision: {
    model: "gpt-6.1-terra",
    reasoning: "none",
    toolChoice: "none",
    listTools: false,
    contextWindowTokens: 1_050_000,
  },
  transcribe: { model: "gpt-transcribe" },
  compaction: {
    model: "gpt-6-luna",
    reasoning: "none",
    contextWindowTokens: 1_050_000,
  },
  memory: {
    model: "gpt-6-luna",
    reasoning: "none",
    contextWindowTokens: 1_050_000,
    // Only where an adapter stands behind it (the founders' stack); alone, as before (MFV2).
    budgetWithOneBehindMs: routeDeadlines.memoryWithOneBehindMs,
  },
  // Only ever asked literal questions, as work ends, and nobody is waiting on each one.
  judge: { model: "gpt-6-luna", reasoning: "none" },
};

/**
 * TypeSafe's decision model, for every quick decision a market may send it. Pinned, because an
 * alias moves and every threshold here was set on one version. Its p99 was 448 ms from India on
 * 294 calls, so a call this late has hung, and the next on the chain gets what time is left.
 */
export const jevRoute = {
  model: "jev-1.14.0",
  firstOutputMs: routeDeadlines.jevFirstOutputMs,
};

/**
 * Who answers each family of quick questions. Policy still decides on each call: Jev is first,
 * with Decisions behind it, and TypeSafe's standard terms set no limit on how long it keeps
 * content, so a person's words reach it at `internal` on the open-retention exception and above it
 * only once a zero-retention agreement is recorded on its declaration. A plain statement of age is
 * never stopped on from this model, so the second reading stays with the one that can stop
 * anyone. `pnpm eval:safety` and `pnpm eval:route` measure it.
 */
export const decideChains = {
  message: ["typesafe", "openai"],
  safety: ["typesafe", "openai"],
  picture: ["typesafe", "openai"],
  second_reading: ["openai"],
  judge: ["typesafe", "openai"],
};

/**
 * The same tiers on Azure. A deployment there carries the name of its model, so a route's
 * model is what goes on the wire. These are Data Zone cells in an EU region, so no GPT-6.x
 * here has a single country.
 */
export const azureEuRoutes: LlmRouteTable = {
  ...openaiRoutes,
  // Azure takes these through structured output, so the tier has to be stated.
  triage: { model: "gpt-6-luna", reasoning: "none" },
  // No LLM call uses this route. The voice port has its own adapter, and none is listed.
  transcribe: { model: "gpt-6-luna" },
};

/** The one current model with a pay-per-token cell in Australia, and only listed there. */
export const azureAuRoutes: LlmRouteTable = {
  triage: { model: "gpt-5.6-sol", reasoning: "none" },
  reply: {
    ...chatOutputCaps.reply,
    model: "gpt-5.6-sol",
    // Still `none` here: `low` on OpenAI's reply was measured on Terra alone (SXS4-1).
    reasoning: "none",
    verbosity: "low",
    toolChoice: "none",
    listTools: false,
    contextWindowTokens: 1_050_000,
    ...routeDeadlines.reply,
  },
  coordinator: {
    ...chatOutputCaps.coordinator,
    model: "gpt-5.6-sol",
    reasoning: "low",
    verbosity: "low",
    contextWindowTokens: 1_050_000,
    ...routeDeadlines.coordinator,
  },
  deep: {
    model: "gpt-5.6-sol",
    reasoning: "low",
    contextWindowTokens: 1_050_000,
    ...routeDeadlines.deep,
  },
  browserWorker: {
    model: "gpt-5.6-sol",
    reasoning: "low",
    contextWindowTokens: 1_050_000,
    ...routeDeadlines.browserWorker,
  },
  vision: {
    model: "gpt-5.6-sol",
    reasoning: "none",
    toolChoice: "none",
    listTools: false,
    contextWindowTokens: 1_050_000,
  },
  // No LLM call uses this route. The voice port has its own adapter, and none is listed.
  transcribe: { model: "gpt-5.6-sol" },
  compaction: {
    model: "gpt-5.6-sol",
    reasoning: "none",
    contextWindowTokens: 1_050_000,
  },
  memory: {
    model: "gpt-5.6-sol",
    reasoning: "none",
    contextWindowTokens: 1_050_000,
  },
  judge: { model: "gpt-5.6-sol", reasoning: "none" },
};

/** A route's next models, none of them the one it starts on. */
function without(model: string, ...ids: readonly string[]) {
  const fallbacks = [...new Set(ids.filter((id) => id !== model))];
  return fallbacks.length > 0 ? { fallbacks } : {};
}

/**
 * The same tiers on Claude. A tier a model cannot honour stays stated here, and the adapter
 * says what it sends instead, on each call and to `pnpm ctl doctor`. Every 5.5 model's
 * window is 1M tokens, from its model card on Bedrock.
 */
function claudeRoutes(models: {
  readonly fast: string;
  readonly main: string;
  readonly deep: string;
}): LlmRouteTable {
  const contextWindowTokens = 1_000_000;
  return {
    triage: { model: models.fast, reasoning: "none" },
    reply: {
      ...chatOutputCaps.reply,
      model: models.main,
      // Still `none` here: `low` on OpenAI's reply was measured on Terra alone (SXS4-1).
      reasoning: "none",
      verbosity: "low",
      toolChoice: "none",
      listTools: false,
      contextWindowTokens,
      ...without(models.main, models.fast),
      ...routeDeadlines.reply,
    },
    coordinator: {
      ...chatOutputCaps.coordinator,
      model: models.main,
      reasoning: "low",
      verbosity: "low",
      contextWindowTokens,
      ...without(models.main, models.deep),
      ...routeDeadlines.coordinator,
    },
    deep: {
      model: models.deep,
      reasoning: "low",
      contextWindowTokens,
      ...without(models.deep, models.main),
      ...routeDeadlines.deep,
    },
    browserWorker: {
      model: models.main,
      reasoning: "low",
      contextWindowTokens,
      // Behind it what is behind the coordinator, as on OpenAI's table (SS3).
      ...without(models.main, models.deep),
      ...routeDeadlines.browserWorker,
    },
    vision: {
      model: models.main,
      reasoning: "none",
      toolChoice: "none",
      listTools: false,
      contextWindowTokens,
    },
    // No LLM call uses this route. The voice port has its own adapter, and none is listed.
    transcribe: { model: models.fast },
    judge: { model: models.fast, reasoning: "none" },
    compaction: { model: models.fast, reasoning: "none", contextWindowTokens },
    memory: { model: models.fast, reasoning: "none", contextWindowTokens },
  };
}

/** `eu.` from an EU Region stays in the EU. See the adapter's own list of Regions. */
export const bedrockEuRoutes = claudeRoutes({
  fast: "eu.anthropic.claude-haiku-5-5",
  main: "eu.anthropic.claude-sonnet-5-5",
  deep: "eu.anthropic.claude-opus-5-5",
});

/** `au.` routes only between Sydney and Melbourne. */
export const bedrockAuRoutes = claudeRoutes({
  fast: "au.anthropic.claude-haiku-5-5",
  main: "au.anthropic.claude-sonnet-5-5",
  deep: "au.anthropic.claude-opus-5-5",
});

/** Only the bare Opus 5.5 id stays in London, so every route runs on it. */
export const bedrockUkRoutes = claudeRoutes({
  fast: "anthropic.claude-opus-5-5",
  main: "anthropic.claude-opus-5-5",
  deep: "anthropic.claude-opus-5-5",
});

/**
 * The founders' best measured model, on `reply` alone (EQ12, EQ61; plan 6.1): Opus 5.5 at effort
 * `low`, stated, since it cannot turn thinking off and its own default is `medium`. A reply that
 * asks for tools re-runs on this table's `coordinator`, the same model; every other route here
 * serves nothing until a stack lists this adapter for it. No Claude fallback: a failure falls
 * over to OpenAI behind it in the same cell. No hedge either, since Opus's first byte is not
 * Terra's, and more time for a first word, because it thinks first.
 */
function claudeBestRoutes(id: (model: string) => string): LlmRouteTable {
  const routes = claudeRoutes({
    fast: id("claude-haiku-5-5"),
    main: id("claude-opus-5-5"),
    deep: id("claude-opus-5-5"),
  });
  return {
    ...routes,
    reply: {
      ...chatOutputCaps.reply,
      model: id("claude-opus-5-5"),
      reasoning: "low",
      toolChoice: "none",
      listTools: false,
      contextWindowTokens: 1_000_000,
      ...routeDeadlines.slowReply,
    },
    coordinator: {
      ...chatOutputCaps.coordinator,
      model: id("claude-opus-5-5"),
      reasoning: "low",
      contextWindowTokens: 1_000_000,
      ...routeDeadlines.coordinator,
    },
  };
}

/** Bedrock's `global.` profile, at the list price: the plain adapter, retention `none` (EQ12). */
export const bedrockBestRoutes = claudeBestRoutes(
  (model) => `global.anthropic.${model}`
);

/** Anthropic directly, with `inference_geo: us` on every call (the adapter's own promise). */
export const anthropicBestRoutes = claudeBestRoutes((model) => model);

/**
 * GPT-6.2 Sol (6.1 Sol until ruling L12) on `reply`, with the keys we already have (EQ12; plan 6.1): the founders' stack until
 * a Claude key lands, if Sol beats Terra on the battery with no critical failure and a first
 * bubble no slower at p90. Everything else is today's route.
 */
export const openaiBestRoutes: LlmRouteTable = {
  ...openaiRoutes,
  reply: {
    ...chatOutputCaps.reply,
    model: "gpt-6.2-sol",
    // Sol takes `low` at the least: `none` is refused outright (decision EQ77). Measured at `low`
    // on 2026-11-12: 0.969 on the battery's sample, 1.7 to 3.7 s a reply.
    reasoning: "low",
    verbosity: "low",
    toolChoice: "none",
    listTools: false,
    contextWindowTokens: 1_050_000,
    fallbacks: ["gpt-6.1-terra"],
    ...routeDeadlines.reply,
  },
};

/**
 * Every route on OpenRouter, for measuring models and nothing else (decisions ORA6 and ORA8): the
 * best measured model first, then cheaper ones by flag, one route at a time (`--model reply=...`).
 * Opus 5.5 at effort `low` on `reply` and `coordinator`, as on the founders' best stack, with no
 * Claude fallback: a failure falls over to OpenAI behind it, and a measurement that fell over says
 * so. Every other route serves nothing unless an eval puts the adapter on it. OpenRouter's ids
 * name a family and a version, and the adapter refuses any id that is not on its own list.
 */
export const openrouterEvalRoutes: LlmRouteTable = {
  ...claudeRoutes({
    fast: "anthropic/claude-haiku-5.5",
    main: "anthropic/claude-sonnet-5.5",
    deep: "anthropic/claude-opus-5.5",
  }),
  reply: {
    ...chatOutputCaps.reply,
    model: "anthropic/claude-opus-5.5",
    reasoning: "low",
    toolChoice: "none",
    listTools: false,
    contextWindowTokens: 1_000_000,
    ...routeDeadlines.slowReply,
  },
  coordinator: {
    ...chatOutputCaps.coordinator,
    model: "anthropic/claude-opus-5.5",
    reasoning: "low",
    contextWindowTokens: 1_000_000,
    ...routeDeadlines.coordinator,
  },
};

/** OpenRouter's fallback behind Opus 5.5 on the founders' stack (decision BM3). */
const sonnetBehindOpus = { fallbacks: ["anthropic/claude-sonnet-5.5"] };

/**
 * The founders' best model through OpenRouter, on `reply` alone (decisions BM1 and BM3; EQ12,
 * EQ61): Opus 5.5 at effort `low`, the least its listing takes, as on the other best stacks. Only
 * when every provider of Opus fails does Sonnet 5.5 answer, still on OpenRouter, and only when
 * everything there fails does OpenAI's own reply route, behind it in the same cell. A reply that
 * asks for tools re-runs on this table's `coordinator`, on the same two models. Nothing here is a
 * setting these models' listings do not take (no verbosity, service tier or hedge), so the only
 * degradation a call says is the prompt cache key, which OpenRouter does not take (ORA6). Every
 * other route here serves nothing: the stack leaves them on OpenAI.
 */
export const openrouterBestRoutes: LlmRouteTable = {
  ...openrouterEvalRoutes,
  reply: {
    ...chatOutputCaps.reply,
    model: "anthropic/claude-opus-5.5",
    reasoning: "low",
    toolChoice: "none",
    listTools: false,
    contextWindowTokens: 1_000_000,
    ...sonnetBehindOpus,
    ...routeDeadlines.slowReply,
  },
  coordinator: {
    ...chatOutputCaps.coordinator,
    model: "anthropic/claude-opus-5.5",
    reasoning: "low",
    contextWindowTokens: 1_000_000,
    ...sonnetBehindOpus,
    ...routeDeadlines.coordinator,
  },
};

/**
 * One of OpenAI's own routes through OpenRouter (decisions ORF2, ORV11): the model OpenAI's table
 * names, under OpenRouter's id for it, with the same tier, verbosity, caps, window, deadlines and
 * hedge, and the same fallbacks after it, so OpenRouter answers with the models the founders chose,
 * in the order they chose them.
 */
function throughOpenrouter(spec: LlmRouteSpec): LlmRouteSpec {
  const { fallbacks, escalateTo, ...kept } = spec;
  const onOpenrouter: LlmRouteSpec = {
    ...kept,
    model: `openai/${spec.model}`,
  };
  if (fallbacks !== undefined) {
    onOpenrouter.fallbacks = fallbacks.map((model) => `openai/${model}`);
  }
  if (escalateTo !== undefined) {
    onOpenrouter.escalateTo = `openai/${escalateTo}`;
  }
  return onOpenrouter;
}

/**
 * The founders' routes on OpenRouter, behind OpenAI direct (decisions ORV11 and ORV12; the founder,
 * 2026-11-17, about 19:25 IST: "Open router. Now let's make it as a fallback system. Let's keep
 * OpenAI as the primary"). Every route is OpenAI's own, model for model, through OpenRouter, which
 * serves these models from Azure's zero-retention endpoints alone (`routing.ts` in its adapter).
 * Only the routes `openrouter-fallback` lists in `routeAdapters` serve from here, and only once
 * OpenAI has not answered; `transcribe` is the voice port's work, so its line names a model only
 * because a table needs one.
 */
export const openrouterFallbackRoutes: LlmRouteTable = {
  triage: throughOpenrouter(openaiRoutes.triage),
  reply: throughOpenrouter(openaiRoutes.reply),
  coordinator: throughOpenrouter(openaiRoutes.coordinator),
  deep: throughOpenrouter(openaiRoutes.deep),
  browserWorker: throughOpenrouter(openaiRoutes.browserWorker),
  vision: throughOpenrouter(openaiRoutes.vision),
  transcribe: { model: "openai/gpt-6-luna" },
  compaction: throughOpenrouter(openaiRoutes.compaction),
  memory: throughOpenrouter(openaiRoutes.memory),
  judge: throughOpenrouter(openaiRoutes.judge),
};
