import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLocalChromiumPort } from "./port";

/**
 * Chromium this deployment runs itself, one process per browser with a profile folder that is
 * deleted with it. The only browser sealed to the cell. It keeps nothing after a browser closes,
 * records nothing while it runs, and reaches only public http and https addresses.
 *
 * Its live view (decision BW11) relays a person's taps and keystrokes from their phone to the page
 * in memory and never records them: no keystroke, count, length or timing is stored, logged or
 * shown to a model. Frames go to the person's phone and nowhere else.
 */
export const localChromiumDefinition: AdapterFor<"browser"> = defineAdapter({
  probe: noFreeProbe.local,
  requiredEnv: ["CHROMIUM_PATH"],
  // A market's way out that asks for a login (BR3, decision RR10), one name a market.
  optionalEnv: [
    "BROWSER_EGRESS_PROXY_LOGIN_IN",
    "BROWSER_EGRESS_PROXY_LOGIN_AU",
    // Our agent's own key, which signs every request with Web Bot Auth where a market asks (P7).
    "AGENT_CARD_SIGNING_KEY",
  ],
  create: (deps) => createLocalChromiumPort(deps),
  handling: {
    adapterId: "local-chromium",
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
      lastReviewed: "2026-11-06",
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
