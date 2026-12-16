/**
 * Qwen3Guard-Gen on this machine, behind the content-screen port (decisions GU1 to GU5).
 *
 * The weights are Qwen's, Apache-2.0 (https://huggingface.co/Qwen/Qwen3Guard-Gen-0.6B, LICENSE
 * read 2026-11-14), run as GGUF quantisations (mradermacher's, Apache-2.0) on llama.cpp (MIT,
 * Homebrew `llama.cpp`, build 0.7.0). Nothing is sent to anyone: the adapter refuses any host that
 * is not a loopback address, the server keeps no log of prompts (`--log-disable` is not needed for
 * that: llama-server logs timings, not text, unless `--verbose`), and nothing is written to disk.
 * The weights are downloaded once, outside the repository, and never committed.
 */
import type { DataHandlingInput } from "@core/control-plane/types";
import { defineAdapter } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { ScreenUnavailableError } from "@core/ports/content-screen";
import { createQwen3GuardPort, optionsOf } from "./port";

const qwen3GuardLocalHandling = {
  adapterId: "qwen3guard-local",
  port: "content-screen",
  vendor: {
    kind: "first-party",
    hostedIn: "self",
    name: "This deployment (Qwen3Guard-Gen weights, Apache-2.0)",
    legalEntity: "Operator",
    parentJurisdiction: "Cell",
  },
  processing: {
    geo: "CELL",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "A llama.cpp server on a loopback address on the same machine. The adapter refuses any other host.",
  },
  atRest: {
    geo: "NONE",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "Text is read in memory and not kept. The server's prompt cache lives in its memory and goes when it stops.",
  },
  metadata: {
    geo: "CELL",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "Timings and token counts only, in the server's own log on this machine.",
  },
  tlsTermination: {
    geo: "CELL",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "Loopback, never leaves the machine.",
  },
  humanAccess: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
  training: {
    usesContentByDefault: false,
    disabledBy: "impossible",
  },
  retention: {
    defaultContentDays: 0,
    zdr: { available: true, activeForUs: true, carveOuts: [] },
    metadataDays: 0,
  },
  dpa: { url: null, signed: false, transferMechanisms: [] },
  subProcessors: {
    listUrl: null,
    noticeDays: null,
    lastReviewed: "2026-11-14",
  },
  namedExceptions: [],
  features: {},
  evidence: [
    {
      claim: "Qwen3Guard-Gen weights are released under Apache-2.0.",
      url: "https://huggingface.co/Qwen/Qwen3Guard-Gen-0.6B/blob/main/LICENSE",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
    {
      claim:
        "Qwen3Guard sizes, languages (119) and the Safe, Controversial and Unsafe labels.",
      url: "https://arxiv.org/abs/2510.14276",
      sourceType: "P",
      retrieved: "2026-11-14",
    },
    {
      claim: "llama.cpp is MIT-licensed.",
      url: "https://github.com/ggml-org/llama.cpp/blob/master/LICENSE",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
  ],
  reviewBy: "2027-05-14",
} as const satisfies Omit<DataHandlingInput, "port"> & {
  readonly port: "content-screen";
};

/** A port the composition gave no tuning: it reads nothing, so nothing is ever clean (AF6). */
function refuseUntuned() {
  return Promise.reject(
    new ScreenUnavailableError("The screen was given no tuning.")
  );
}

/**
 * On a loopback host only; every variable is optional (GU6). A policy mode reads its policy from the
 * registry, so it is built with the reader (PRG203).
 */
export const qwen3GuardLocalDefinition: AdapterFor<
  "content-screen",
  AdapterDepsWithPrompts
> = defineAdapter({
  handling: qwen3GuardLocalHandling,
  /**
   * Both optional: the host defaults to 127.0.0.1:61401, and the weights to the settings file's.
   * How it asks and its line come only from that file (AF6).
   */
  optionalEnv: ["LOCAL_GUARD_URL", "LOCAL_GUARD_MODEL"],
  usageModels: [
    "qwen3guard-gen-0.6b",
    "qwen3guard-gen-4b",
    "qwen3guard-gen-8b",
  ],
  create: (deps: AdapterDepsWithPrompts) => {
    const tuning = deps.contentScreen;
    // With no tuning passed, nothing is ever read as clean.
    if (tuning === undefined) {
      return { screen: refuseUntuned, maxChars: Number.MAX_SAFE_INTEGER };
    }
    return createQwen3GuardPort(
      deps.fetch,
      optionsOf(deps.env, tuning, deps.prompts)
    );
  },
});
