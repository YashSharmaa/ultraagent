import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createYoutubePort } from "./port";

/**
 * A YouTube video's own watch page, read as any page reader reads it (decision AC4). YouTube sees
 * the address of the video and our deployment's own address, and nothing about the person: no name,
 * no account, no words of theirs. No key, no sign-in and no token of its player.
 */
export const youtubeVideoLinkDefinition: AdapterFor<"video-links"> =
  defineAdapter({
    create: createYoutubePort,
    // No key is sent, so no 401 or 403 here is our key refused: a watch page turned away is that
    // page's alone, and raises no account alarm (RAP11).
    routeOnlyRefusals: () => true,
    handling: {
      adapterId: "youtube",
      port: "video-links",
      vendor: {
        kind: "third-party",
        name: "YouTube",
        legalEntity: "Google LLC",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "A public video's page, read by its address. The site sees the request, wherever it is served from.",
      },
      atRest: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing of the person's is sent. What YouTube keeps of a page request is its own.",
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
          note: "A public video's watch page, read by its address; nothing of the person's is sent.",
        },
      },
      evidence: [
        {
          claim:
            "A watch page carries the video's details and lists its caption tracks; since 2025 a track's words go only to YouTube's own player",
          url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
          sourceType: "FP",
          retrieved: "2026-11-10",
        },
      ],
      reviewBy: "2027-02-10",
    },
  });
