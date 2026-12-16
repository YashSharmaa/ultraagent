import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGiphyPort } from "./port";

/**
 * GIPHY's GIF search, for reaction GIFs (decisions MCH6 and MCH7). Built against a fake only: no key
 * exists yet, so it is unavailable until `GIPHY_API_KEY` is set, and the founders read GIPHY's terms
 * for a chatbot that sends GIFs it cannot screen first (plan section 5, item 4). The search words
 * leave for a US vendor whose retention of them no page we read states, so this claims nothing: it
 * reads as a vendor that keeps data, and a market's data policy decides.
 */
export const giphyDefinition: AdapterFor<"gifs"> = defineAdapter({
  probe: {
    kind: "status-call",
    proves: ["GIPHY_API_KEY"],
    // One trending GIF: free, and it carries no search words.
    request: (env) => ({
      url: `https://api.giphy.com/v1/gifs/trending?${new URLSearchParams({ api_key: env.GIPHY_API_KEY ?? "", limit: "1" }).toString()}`,
    }),
  },
  requiredEnv: ["GIPHY_API_KEY"],
  create: (deps) => createGiphyPort(deps),
  handling: {
    adapterId: "giphy",
    port: "gifs",
    vendor: {
      kind: "third-party",
      name: "GIPHY",
      legalEntity: "GIPHY, Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "No page we read says where a search is served from.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "No page we read says how long search words are kept.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: { usesContentByDefault: "unknown", disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: "unknown",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-16",
    },
    namedExceptions: [
      {
        // A search of a public library, as a web search is: the words name a reaction, not a person.
        id: "public-web",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "What goes is a few words of what the reaction is, which the coordinator writes with nothing of who the person is. The GIF comes back as GIPHY's address, which the channel fetches; we keep no copy.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Search is GET api.giphy.com/v1/gifs/search with api_key, q (50 characters at most), limit (50 at most on a beta key) and rating (g, pg, pg-13, r)",
        url: "https://developers.giphy.com/docs/api/endpoint/",
        sourceType: "FP",
        retrieved: "2026-11-16",
      },
      {
        claim:
          "Each GIF object carries its rating, and renditions (original, downsized under 2 MB) with a public url",
        url: "https://developers.giphy.com/docs/api/schema/",
        sourceType: "FP",
        retrieved: "2026-11-16",
      },
    ],
    reviewBy: "2027-02-14",
  },
});
