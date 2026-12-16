import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOpenGraphVideoPort } from "./port";

/**
 * A Reel or another short video on a social site, read from the Open Graph tags its own page
 * declares, and its film fetched from the site's own servers where the page names one (decision AC4).
 * The site sees the video's address and our deployment's, and nothing of the person.
 */
export const openGraphVideoLinkDefinition: AdapterFor<"video-links"> =
  defineAdapter({
    create: createOpenGraphVideoPort,
    handling: {
      adapterId: "open-graph-video",
      port: "video-links",
      vendor: {
        kind: "third-party",
        name: "The site that hosts the video",
        legalEntity: "That site's operator",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "A public video's page and its film, read by their addresses.",
      },
      atRest: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing of the person's is sent. The film is held in memory for one look and not kept.",
      },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: {
        usesContentByDefault: false,
        disabledBy: "not-applicable",
      },
      retention: {
        defaultContentDays: 0,
        zdr: { available: false, activeForUs: false, carveOuts: [] },
        metadataDays: "unknown",
      },
      dpa: { url: null, signed: false, transferMechanisms: [] },
      subProcessors: {
        listUrl: null,
        noticeDays: null,
        lastReviewed: "2026-11-10",
      },
      namedExceptions: [
        {
          id: "public-web",
          covers: ["processing", "atRest", "metadata"],
          note: "A public video's page leaves for the site that serves it.",
        },
      ],
      // Read only where a market has `videoLinks` on (adapters-stacks-12): nothing of the person's
      // goes, as the base claims say.
      features: {
        videoLinks: {
          note: "A public video's page and its film, read by their addresses; nothing of the person's is sent.",
        },
      },
      evidence: [
        {
          claim:
            "Open Graph's og:video names a page's video for link previews; a page served to a reader that is not signed in may carry no tags at all",
          url: "https://ogp.me/#structured",
          sourceType: "FP",
          retrieved: "2026-11-10",
        },
      ],
      reviewBy: "2027-02-10",
    },
  });
