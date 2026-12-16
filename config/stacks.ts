/**
 * The vendor stacks and their ports, kept beside `config/control-plane.ts` so that file stays under
 * its cap (HKA1, as the tools table in WX2). A market names one as its `stack`; the models each
 * route runs on are in `config/models.ts`.
 */
import { parseEnvOverrides } from "@core/control-plane/overrides";
import type { ControlPlaneInput } from "@core/control-plane/types";
import { coverageMandateRails, coveragePorts } from "./market-coverage";
import {
  anthropicBestRoutes,
  azureAuRoutes,
  azureEuRoutes,
  bedrockAuRoutes,
  bedrockBestRoutes,
  bedrockEuRoutes,
  bedrockUkRoutes,
  decideChains,
  jevRoute,
  openaiBestRoutes,
  openaiRoutes,
  openrouterBestRoutes,
  openrouterEvalRoutes,
  openrouterFallbackRoutes,
} from "./models";
import { travelPartners } from "./settings";

/**
 * The three helper jobs on the founders' own model hosts, as up to v0.26.0 (round 3b, LOC1): served
 * on loopback, each needing its host's address. Off by default since round l12 (ruling L4, LL1):
 * `LOCAL_HELPER_MODELS=1` puts them on every stack, for going back (`overridesWithLocalHelpers`).
 * Retired since v0.33.18 (LHG2, LHG5): lanes screen with the hosted guard; no local model host.
 */
export const localHelperPorts = {
  "content-screen": ["qwen3guard-local"],
  "memory-search": ["local-llama-memory"],
  ocr: ["local-llama-ocr"],
};

/**
 * The same jobs on OpenAI, called directly (round l12, rulings L1 and L3; LG1, LM1, LO1): the guard
 * on its small model with our policy, memory on its embedder (OpenRouter's reranker built and off,
 * LM9), pages on its vision and deep routes. Nothing behind any of them: no fallback to this
 * machine. The Jev guard (`typesafe-jev`) is built and listed nowhere (L11a: it let one more
 * planted attack through, LG6).
 */
const hostedHelperPorts = {
  "content-screen": ["openai-guard"],
  "memory-search": ["openai-openrouter-memory"],
  ocr: ["openai-ocr"],
};

/** The travel partners whose desk and own switch are on (TV2-1). */
function travelPartnersOn(
  ids: readonly (keyof typeof travelPartners.partners)[]
): string[] {
  return travelPartners.enabled
    ? ids.filter((id) => travelPartners.partners[id].enabled)
    : [];
}

/**
 * Everything but the model on a stack for a region. Neither voice nor hosted search has an
 * adapter there yet, and listing the direct ones would only have policy refuse them.
 */
const regionalPorts = {
  channel: {
    telegram: ["telegram"],
    imessage: ["linq-imessage"],
    whatsapp: ["whatsapp-cloud"],
    simulator: ["simulator"],
  },
  voice: [],
  search: ["brave"],
  "page-read": ["own-reader", "jina"],
  // The browser service in production (BW15), and Chromium in this process where none runs.
  browser: ["browser-pod", "local-chromium"],
  // The agent's own address. Serves nothing until a market turns `agentEmail` on (AM1, AM3).
  "agent-mail": ["resend"],
  // A person's own accounts. A call goes only to the adapter of whoever issued its grant, and
  // every provider after Google is off unless the market turns its feature on (wave 4, B).
  mail: ["google-mail", "outlook-mail", "outlook-mail-relay"],
  calendar: ["google-calendar", "outlook-calendar", "outlook-calendar-relay"],
  contacts: ["google-contacts", "outlook-contacts"],
  "team-chat": ["slack", "microsoft-teams"],
  notes: ["notion"],
  crm: ["hubspot", "attio", "affinity", "salesforce"],
  // HubSpot's marketing side, on the same sign-in as its CRM (B2HSM1).
  marketing: ["hubspot-marketing"],
  social: ["linkedin"],
  // Wave 9 (9E): tasks on Google's grant (WA2), and Linear and GitHub by a key (WA5). The connector,
  // files and meeting-notes chains are in `config/market-coverage.ts` (field round 2).
  tasks: ["google-tasks"],
  issues: ["linear"],
  "code-host": ["github"],
  payouts: ["stripe"],
  // A shared video's own page, read where a market has `videoLinks` on (AC4).
  "video-links": ["youtube", "open-graph-video"],
  payments: [
    "link",
    "shopify-cart",
    "checkout-handoff",
    "upi-link",
    // Planned rails, which serve nothing until each is built and its mode listed on a market.
    "shop-pay",
    "ucp",
    "ap2",
    "visa-intelligent-commerce",
    "mastercard-agent-pay",
    "mpp",
    "x402",
    "link-card",
    "card-vault",
  ],
  // Booking: the browser is the main source for flights, stays, events and places (RV2), so
  // only links to the seller's own page are here. Duffel, Ticketmaster and Places stay built and
  // off; a market's `overrides` puts one back.
  // A travel partner is listed only once its switches are on (TV2-1).
  flights: [
    ...travelPartnersOn(["duffel-orders", "amadeus"]),
    "google-flights-link",
  ],
  stays: [
    ...travelPartnersOn(["expedia-rapid", "booking-demand"]),
    "google-hotels-link",
  ],
  // Partners first, each off until its agreement and keys (BKR1); then the links.
  reservations: [
    "opentable-api",
    "thefork-api",
    "sevenrooms-api",
    "resy-api",
    "reserve-with-google",
    "opentable-link",
    "thefork-link",
    "tock-api",
    "google-maps-link",
  ],
  places: [],
  // Off until OPEN_METEO_API_KEY is set (the paid API; the free one is non-commercial only), and
  // a weather question goes on from search as before (KH6).
  weather: ["open-meteo"],
  // Other agents at the domain a person names, behind `a2aInbound` and `a2aOutbound` (P4, P5).
  "agent-peers": ["a2a"],
  "sms-code": ["twilio-verify", "fake-sms"], // SMS2
  rides: ["uber-link"],
  tickets: [],
  media: ["local-media"],
  blob: ["s3-compatible"],
  telemetry: ["db", "otlp", "console"],
  // Then this server's own disk where the cell names it (OPH28).
  anchor: ["s3-object-lock", "server-disk", "local-file"],
  // Self-declaring is off where a market asks for more, so the stub answers there.
  age: ["self-declare", "age-vendor-stub"],
  document: ["local-documents"],
  // Global only, so a regional stack has none.
  image: [],
  // A machine for a code job on the cell's own gVisor runner, like the browser service (HX30).
  // Serves nothing until a market turns `codeExecution` on.
  compute: ["compute-pod"],
  // Under a mandate, behind `paymentRails` and `config/settings.ts`, both off (PM7, R2X3).
  "mandate-payments": [
    "stripe-mandates",
    "paypal-mandates",
    "razorpay-mandates",
    "cashfree-mandates",
    "payu-mandates",
    ...coverageMandateRails,
  ],
  // Nothing serves these yet: a founder lists one once its keys or model exist (R2X3).
  telephony: [],
  "call-agent": [],
  // The helper jobs (round l12, LL1): on for the founders at internal through each feature's switch.
  ...hostedHelperPorts,
  ...coveragePorts,
};

/** The regional ports with the global-only vendors added, as `openai-direct` serves them. */
const directPorts = {
  ...regionalPorts,
  // ElevenLabs speaks first; OpenAI keeps hearing notes (VOX3).
  voice: ["elevenlabs-voice", "openai-transcribe"],
  search: ["brave", "openai-web-search"],
  // Our own browser first; the hosted one only after a site drops ours (BR2).
  browser: ["browser-pod", "local-chromium", "kernel"],
  // Off in every market until it turns `imageGeneration` on (`launchFeatures`, config/features.ts).
  image: ["openai-image"],
};

export const stacks: ControlPlaneInput["stacks"] = {
  "openai-direct": {
    llm: {
      adapters: ["openai"],
      routes: { openai: openaiRoutes },
      decide: decideChains,
      decideModels: { typesafe: jevRoute },
    },
    ...directPorts,
  },

  // The founders' best measured model at `internal` (EQ12, EQ61): a market's `internalStack`
  // names one of these, and FD1's overlay swaps it in at `internal` only. Each moves `reply`
  // alone, with OpenAI behind it in the same cell; triage, quick questions, the look-back and
  // compaction stay as they are. None is assigned: a key, the vendor's attestation and the
  // model gate come first (`pnpm eval:eq-gate`, plan 6.4). Bedrock with retention `none` is the
  // only Claude stack that may be assigned by default.
  "claude-best-bedrock": {
    llm: {
      adapters: ["openai"],
      routes: {
        openai: openaiRoutes,
        "bedrock-anthropic": bedrockBestRoutes,
      },
      routeAdapters: { reply: ["bedrock-anthropic", "openai"] },
      decide: decideChains,
      decideModels: { typesafe: jevRoute },
    },
    ...directPorts,
  },
  // Anthropic keeps a chat its safety systems flag for up to two years, which forget cannot
  // reach, so this serves only at `internal` and only after the founders sign that line, which
  // the adapter's own attestation holds (EQ12).
  "claude-best-direct": {
    internalOnly: true,
    llm: {
      adapters: ["openai"],
      routes: { openai: openaiRoutes, anthropic: anthropicBestRoutes },
      routeAdapters: { reply: ["anthropic", "openai"] },
      decide: decideChains,
      decideModels: { typesafe: jevRoute },
    },
    ...directPorts,
  },
  // GPT-6.2 Sol on `reply` (6.1 Sol until L12), until a Claude key lands, if it beats Terra (plan 6.1).
  "openai-best": {
    llm: {
      adapters: ["openai"],
      routes: { openai: openaiBestRoutes },
      decide: decideChains,
      decideModels: { typesafe: jevRoute },
    },
    ...directPorts,
  },

  // OpenRouter, for measuring models and nothing else (ORA1 to ORA9). Internal only, no
  // market names it and FD1's overlay never brings it: an eval puts it on the dev market for one
  // run (`--stack openrouter-eval`, with `--model reply=...`). `reply` and `coordinator` go to
  // OpenRouter first, with OpenAI behind each in the same cell; quick questions stay on Jev.
  "openrouter-eval": {
    internalOnly: true,
    llm: {
      adapters: ["openai"],
      routes: { openai: openaiRoutes, openrouter: openrouterEvalRoutes },
      routeAdapters: {
        reply: ["openrouter", "openai"],
        coordinator: ["openrouter", "openai"],
      },
      decide: decideChains,
      decideModels: { typesafe: jevRoute },
    },
    ...directPorts,
  },

  // The founders' best model, built for `internal` (BM1 to BM6; EQ12, EQ61): `reply` on
  // Opus 5.5 through OpenRouter, pinned to the providers that serve it with zero retention and
  // falling back between them, then Sonnet 5.5 there, then OpenAI's own reply route behind it in
  // the same cell. Every other route, triage, quick questions on Jev, the look-back and compaction
  // stay as `openai-direct` has them. No market names it, by the founders' choice (BM10); a line
  // in `in`, `au` or `us` in config/control-plane.ts makes it that market's internal stack, so
  // FD1's overlay brings it at `internal` and never at beta or live. It serves once the adapter's
  // three attestations are in the file and its key is in the environment; until then, and
  // whenever everything on OpenRouter fails, OpenAI answers and AL22 tells the founders why.
  "openrouter-best": {
    internalOnly: true,
    llm: {
      adapters: ["openai"],
      routes: { openai: openaiRoutes, openrouter: openrouterBestRoutes },
      routeAdapters: { reply: ["openrouter", "openai"] },
      decide: decideChains,
      decideModels: { typesafe: jevRoute },
    },
    ...directPorts,
  },

  // The founders' stack (ORV11, ORV12): OpenAI direct first, OpenRouter behind it with the same
  // models. The browser worker, compaction, transcription, search, the judge, the memory look-back
  // and triage stay alone (ORF1, AF21).
  "openrouter-fallback": {
    internalOnly: true,
    llm: {
      adapters: ["openai"],
      routes: { openai: openaiRoutes, openrouter: openrouterFallbackRoutes },
      routeAdapters: {
        reply: ["openai", "openrouter"],
        coordinator: ["openai", "openrouter"],
        deep: ["openai", "openrouter"],
        vision: ["openai", "openrouter"],
        memory: ["openai", "openrouter"],
      },
      decide: decideChains,
      decideModels: { typesafe: jevRoute },
    },
    ...directPorts,
  },

  // Not assigned to any market. Moving one here takes its `stack` and a `dataPolicy` that
  // asks for what these claim, and each adapter in the chain still has to pass that
  // policy and its attestations. A market must also pass `pnpm eval:route` first, because
  // the same prompt does not behave the same on another model. Each chain falls over to
  // the other vendor in the same region, never outside it.
  "azure-eu": {
    llm: {
      adapters: ["azure-openai-eu", "bedrock-anthropic-eu"],
      routes: {
        "azure-openai-eu": azureEuRoutes,
        "bedrock-anthropic-eu": bedrockEuRoutes,
      },
    },
    ...regionalPorts,
  },
  "bedrock-claude-eu": {
    llm: {
      adapters: ["bedrock-anthropic-eu", "azure-openai-eu"],
      routes: {
        "bedrock-anthropic-eu": bedrockEuRoutes,
        "azure-openai-eu": azureEuRoutes,
      },
    },
    ...regionalPorts,
  },
  "bedrock-claude-uk": {
    llm: {
      adapters: ["bedrock-anthropic-uk"],
      routes: { "bedrock-anthropic-uk": bedrockUkRoutes },
    },
    ...regionalPorts,
  },
  "bedrock-claude-au": {
    llm: {
      adapters: ["bedrock-anthropic-au", "azure-openai-au"],
      routes: {
        "bedrock-anthropic-au": bedrockAuRoutes,
        "azure-openai-au": azureAuRoutes,
      },
    },
    ...regionalPorts,
  },
  "azure-au": {
    llm: {
      adapters: ["azure-openai-au", "bedrock-anthropic-au"],
      routes: {
        "azure-openai-au": azureAuRoutes,
        "bedrock-anthropic-au": bedrockAuRoutes,
      },
    },
    ...regionalPorts,
  },
};

/**
 * The emergency layer's entries that put every stack's guard, memory search and page reader on the
 * local adapters (round l12, ruling L4; decision LL2).
 */
export function localHelperOverrides(): Record<string, readonly string[]> {
  return Object.fromEntries(
    Object.keys(stacks).flatMap((id) =>
      Object.entries(localHelperPorts).map(([port, chain]) => [
        `stacks.${id}.${port}`,
        chain,
      ])
    )
  );
}

/**
 * The one switch back to the local helper models (ruling L4): with `LOCAL_HELPER_MODELS` set to
 * "1", the process reads `CONTROL_PLANE_OVERRIDES` with `localHelperOverrides` under it, so any
 * entry the environment names itself still wins. No lane sets it since v0.33.18 (LHG2, LHG5); a
 * deployment, the founders' bot included, could go back by this line alone. An overrides value
 * that is not a JSON object is handed on as it came, so it is still refused as unreadable.
 */
export function overridesWithLocalHelpers(
  overrides: string | undefined,
  localHelperModels: string | undefined
) {
  if (localHelperModels?.trim() !== "1") return overrides;
  const own = parseEnvOverrides(overrides);
  if (own.unreadable !== undefined) return overrides;
  return JSON.stringify({
    ...localHelperOverrides(),
    ...Object.fromEntries(
      own.entries.map((entry) => [entry.path, entry.value])
    ),
  });
}
