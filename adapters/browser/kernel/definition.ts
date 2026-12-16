import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createKernelPort } from "./port";
import { kernelCostMicros } from "./prices";

/**
 * Hosted browsers. Its regions are a latency setting, not residency, by its own
 * docs. Its training position is not stated (its data processing agreement, last modified
 * 2026-04-13, does not mention it), so with `requireNoTraining` this adapter is denied until a
 * human records written evidence here. Its key, `KERNEL_API_KEY`, is declared: wherever it is unset,
 * this adapter is unavailable and `pnpm ctl doctor` names it. Built and tested against a fake of its
 * API alone.
 */
export const kernelDefinition: AdapterFor<"browser"> = defineAdapter({
  probe: {
    kind: "status-call",
    proves: ["KERNEL_API_KEY"],
    // The list of our own browser sessions: free, and it opens none.
    request: (env) => ({
      url: "https://api.onkernel.com/browsers",
      headers: { authorization: `Bearer ${env.KERNEL_API_KEY ?? ""}` },
    }),
  },
  requiredEnv: ["KERNEL_API_KEY"],
  create: (deps) => createKernelPort(deps),
  // Each browser's GB-seconds as it closes (SXSY3-6), from `prices.ts`.
  pricing: kernelCostMicros,
  handling: {
    adapterId: "kernel",
    port: "browser",
    vendor: {
      kind: "third-party",
      name: "Kernel",
      legalEntity: "Kernel",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "US",
      scope: "country",
      enforcement: "best-effort",
      note: "Defaults to us-east. The docs say regions do not guarantee residency.",
    },
    atRest: {
      geo: "US",
      scope: "country",
      enforcement: "best-effort",
      note: "Profiles, replays and session metadata may be stored or processed in the US.",
    },
    metadata: {
      geo: "US",
      scope: "country",
      enforcement: "best-effort",
    },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: "unknown",
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: 30,
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [
      {
        id: "public-web",
        covers: [],
        note: "Sites the browser visits sit wherever they sit.",
      },
    ],
    features: {
      // Opened only after a site dropped the connection of a browser this deployment runs, with
      // the same honest agent token and stealth off (decision BR2). What it sees is the page.
      cloudBrowserFallback: {
        note: "Opened only after a site dropped our own browser's connection. It says it is an AI agent, runs with stealth off and solves no challenge.",
      },
    },
    evidence: [
      {
        claim:
          "Stealth mode adds a managed proxy and a CAPTCHA solver, so it is never turned on here",
        url: "https://www.kernel.sh/docs/browsers/bot-detection/stealth",
        sourceType: "FP",
        retrieved: "2026-11-27",
      },
      {
        claim:
          "The data processing agreement (last modified 2026-04-13) has Kernel process personal data for the agreement's purposes and the customer's documented instructions, and does not mention training",
        url: "https://www.kernel.sh/docs/dpa",
        sourceType: "FP",
        retrieved: "2026-11-27",
      },
      {
        claim:
          "Regional browsers do not provide a residency guarantee, and data may be in the US",
        url: "https://kernel.sh/docs/browsers/regions",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "Replays are kept 1, 7 or 30 days by plan. Training position not stated",
        url: "https://www.kernel.sh/pricing",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
