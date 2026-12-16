/**
 * When each priced adapter's table was read (decision OV7), by adapter id. Each table carries its
 * own date where it lives in an adapter folder; the ones that live in a port module this round
 * does not change carry theirs here, with the check that dated them. `price.review_days_left`
 * counts down to each, and the doctor and AL15 say when one is past.
 */
import { appCallPriceBook } from "@adapters/apps/composio/prices";
import { kernelPrice } from "@adapters/browser/kernel/prices";
import { computePrice } from "@adapters/compute/compute-pod/definition";
import { anthropicPriceBook } from "@adapters/llm/anthropic/prices";
import { azureAuPriceBook } from "@adapters/llm/azure-openai/prices";
import { bedrockPriceBook } from "@adapters/llm/bedrock-anthropic/prices";
import { openaiPriceBook } from "@adapters/llm/openai/prices";
import { openrouterPriceBook } from "@adapters/llm/openrouter/prices";
import { typesafePriceBook } from "@adapters/llm/typesafe/definition";
import { openaiImagePriceBook } from "@adapters/image/openai-image/port";
import { openaiGuardPriceBook } from "@adapters/content-screen/openai-guard/port";
import { typesafeJevGuardPriceBook } from "@adapters/content-screen/typesafe-jev/port";
import { hostedMemoryPriceBook } from "@adapters/memory-search/openai-openrouter/port";
import { openaiOcrPriceBook } from "@adapters/ocr/openai-vision/port";
import type { PriceBook } from "@core/control-plane/costs";

/** Checked against the vendors' own pages on 2026-11-10 (observability plan 3.3.3). */
const checkedThisRound = { readOn: "2026-11-10", validUntil: {} } as const;

export const priceBooks = {
  openai: openaiPriceBook,
  "openai-image": openaiImagePriceBook,
  anthropic: anthropicPriceBook,
  "bedrock-anthropic": bedrockPriceBook,
  "bedrock-anthropic-eu": bedrockPriceBook,
  "bedrock-anthropic-uk": bedrockPriceBook,
  "bedrock-anthropic-au": bedrockPriceBook,
  "azure-openai-au": azureAuPriceBook,
  openrouter: openrouterPriceBook,
  typesafe: typesafePriceBook,
  // The helper jobs of round l12, each table dated where it lives in its adapter (LG1, LJ3, LM3, LO4).
  "openai-guard": { ...openaiGuardPriceBook, validUntil: {} },
  "typesafe-jev": { ...typesafeJevGuardPriceBook, validUntil: {} },
  "openai-openrouter-memory": { ...hostedMemoryPriceBook, validUntil: {} },
  "openai-ocr": openaiOcrPriceBook,
  // A held machine-second, from the runner's list price (decision HX36).
  "compute-pod": { readOn: computePrice.readOn, validUntil: {} },
  // A hosted browser's GB-second, from its own pricing pages (SXSY3-6).
  kernel: { readOn: kernelPrice.readOn, validUntil: {} },
  // $10 per 1,000 searches plus Luna's tokens.
  "openai-web-search": checkedThisRound,
  // $0.0045 a minute to transcribe; speech on gpt-realtime-2.1-mini.
  "openai-transcribe": checkedThisRound,
  // $5 per 1,000, with $5 of credit a month.
  brave: checkedThisRound,
  // Read the same day.
  "google-places": checkedThisRound,
  duffel: checkedThisRound,
  "duffel-stays": checkedThisRound,
  // Duffel's orders, on the price its search is (TV2-1).
  "duffel-orders": checkedThisRound,
  // Sound effects $0.12 a minute, music $0.15 and isolation $0.12, from ElevenLabs' API price page
  // as the files-and-media plan read it (MNS4); the adapter prices each call by its seconds.
  "elevenlabs-sound": { readOn: "2026-11-16", validUntil: {} },
  // Scribe v2 $0.20 an hour, and per 1,000 characters $0.04 for Flash and v4 Turbo and $0.08 for
  // Multilingual, v3 and v4, from ElevenLabs' API price page (2026-11-14 and 2026-11-17); the
  // adapter prices each call by its characters or seconds.
  "elevenlabs-voice": { readOn: "2026-11-17", validUntil: {} },
  // The app catalogue's price per call, by class, from the provider's platform pricing page.
  composio: appCallPriceBook,
} as const satisfies Readonly<Record<string, PriceBook>>;
