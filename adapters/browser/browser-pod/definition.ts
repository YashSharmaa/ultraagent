import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createPodPort } from "./port";

/**
 * The browser service this deployment runs in the cell, reached from each agent copy over the
 * network behind the ingress with a shared secret (decision BW15). It runs local-chromium, so it
 * keeps, records and reaches exactly what that does: nothing after a browser closes, nothing while
 * it runs, and only public http and https addresses. A live view's keystrokes are relayed in
 * memory between the person's phone and the page and never recorded.
 */
export const browserPodDefinition: AdapterFor<"browser"> = defineAdapter({
  probe: noFreeProbe.ownService,
  requiredEnv: ["BROWSER_POD_URL", "BROWSER_POD_SECRET"],
  create: (deps) => createPodPort(deps),
  handling: {
    adapterId: "browser-pod",
    port: "browser",
    vendor: {
      kind: "first-party",
      name: "This deployment",
      legalEntity: "Operator",
      parentJurisdiction: "Cell",
    },
    processing: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    atRest: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
    metadata: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
    tlsTermination: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    humanAccess: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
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
      lastReviewed: "2026-11-07",
    },
    namedExceptions: [
      {
        id: "public-web",
        covers: [],
        note: "Sites the browser visits sit wherever they sit.",
      },
    ],
    features: {
      liveView: {
        note: "Keystrokes and taps are relayed in memory from the person's phone to the page and never recorded. Frames go to their phone only. Nothing is kept once the view closes.",
      },
    },
    evidence: [],
    reviewBy: "2027-11-04",
  },
});
