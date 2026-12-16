import { defineAdapter } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { openaiOcrHandling } from "./handling";
import { createOpenaiOcr, openaiOcrPrice } from "./port";

/**
 * Pictures of pages read by OpenAI vision, Hindi included, and statements read as tables
 * (decisions LO1 to LO7). The page goes to OpenAI unstored, on the deployment's own key, as the
 * product's other OpenAI calls do. The local readers (`local-llama-ocr`) stay in the tree, off by
 * default (ruling L4). Every read is told the registry's words, so it is built with the reader
 * (PRG203).
 */
export const openaiOcrDefinition: AdapterFor<"ocr", AdapterDepsWithPrompts> =
  defineAdapter({
    // Its own mapper (`port.ts`, `ocr.auth`) reads a 401 or 403 as OpenAI refusing our key (RAP11).
    forbiddenIsTheKey: true,
    family: "openai-vision",
    probe: { kind: "same-as", adapter: "openai" },
    // Its models are the product's OpenAI routes, read per call (ruling L12), so the labels' closed
    // list already holds every one it can name.
    routesFrom: "openai",
    requiredEnv: ["OPENAI_API_KEY"],
    create: (deps: AdapterDepsWithPrompts) =>
      createOpenaiOcr(openaiOcrDefinition.handling, deps),
    pricing: openaiOcrPrice,
    handling: { ...openaiOcrHandling, port: "ocr" },
  });
