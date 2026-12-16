import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { localOcrHandling } from "./handling";
import { createLocalOcr } from "./port";

/**
 * Scanned pages read on this machine (MX13): PaddleOCR-VL for pages and, on a second local server
 * where one is set, GLM-OCR for tables (MX15). Loopback or the private network only.
 */
export const localOcrDefinition: AdapterFor<"ocr"> = defineAdapter({
  family: "local-llama",
  create: createLocalOcr,
  handling: { ...localOcrHandling, port: "ocr" },
  probe: noFreeProbe.local,
  requiredEnv: ["OCR_LOCAL_URL"],
  optionalEnv: [
    "OCR_LOCAL_MODEL",
    "OCR_LOCAL_TABLE_URL",
    "OCR_LOCAL_TABLE_MODEL",
  ],
});
