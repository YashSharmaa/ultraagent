import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLocalMediaPort } from "./port";

/**
 * Decoding, transcoding and reading files, all inside this deployment. No vendor sees
 * any of it. One thing it needs from the host, which no package brings along: an `ffmpeg`
 * binary on `PATH` or at `FFMPEG_PATH`, with the `aac` and `libopus` encoders. On Debian
 * or Ubuntu that is `apt-get install --no-install-recommends ffmpeg`, on Alpine `apk add
 * ffmpeg`, and on a Mac `brew install ffmpeg`. Without one, voice notes in containers the
 * transcriber refuses get an honest note, and nothing crashes.
 */
export const localMediaDefinition: AdapterFor<"media"> = defineAdapter({
  optionalEnv: ["FFMPEG_PATH", "PATH"],
  create: createLocalMediaPort,
  handling: {
    adapterId: "local-media",
    port: "media",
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
    atRest: {
      geo: "NONE",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "A transcode holds audio in a private temporary folder for as long as it runs, and removes it.",
    },
    metadata: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
    tlsTermination: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "Nothing leaves this process, apart from the transcoder it starts on this host.",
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
    features: {},
    evidence: [],
    reviewBy: "2027-11-04",
  },
});
