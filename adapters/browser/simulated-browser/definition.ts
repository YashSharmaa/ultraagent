import { PortUnsupportedError, defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type { BrowserPort } from "@core/ports/browser";
import type { BrowserHolder } from "@core/ports/browser-live";
import { createSimulatedLiveStream } from "./live";

const refuse = () =>
  Promise.reject(new PortUnsupportedError("simulated-browser", "browsing"));

/**
 * A browser that opens nothing, for the dev market only. It lets the worker's whole
 * path run in a test with no vendor and no real browser, and each thing it is asked to
 * do fails the way a vendor outage would. Its live view is a fake stream (`live.ts`), so the
 * handoff can be built and tested with no browser: it hands over and back any id it is given.
 */
export const simulatedBrowserDefinition: AdapterFor<"browser"> = defineAdapter({
  devOnly: true,
  create: (deps): BrowserPort => {
    const holders = new Map<string, BrowserHolder>();
    return {
      capabilities: refuse,
      create: refuse,
      get: refuse,
      resize: refuse,
      destroy: refuse,
      findProfileWriter: refuse,
      debugEndpoint: refuse,
      observe: refuse,
      target: refuse,
      act: refuse,
      input: refuse,
      capture: refuse,
      // eslint-disable-next-line require-yield -- A stream with nothing in it.
      async *navigations() {
        await refuse();
      },
      control: (id, holder) => {
        holders.set(id, holder);
        return Promise.resolve();
      },
      hold: () => Promise.resolve(),
      openLiveView: (id, request) =>
        holders.get(id) === "person"
          ? Promise.resolve({
              kind: "stream",
              stream: createSimulatedLiveStream(request, deps.now),
            })
          : Promise.reject(
              new PortUnsupportedError(
                "simulated-browser",
                "a live view the agent still holds"
              )
            ),
      exportSignIn: refuse,
      readMedia: refuse,
      renderCard: refuse,
    };
  },
  handling: {
    adapterId: "simulated-browser",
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
    atRest: { geo: "NONE", scope: "country", enforcement: "endpoint-bound" },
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
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [],
    features: {
      liveView: {
        note: "A fake stream. It holds no page and keeps nothing it is sent.",
      },
    },
    evidence: [],
    reviewBy: "2027-11-04",
  },
});
