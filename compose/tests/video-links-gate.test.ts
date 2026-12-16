/**
 * A shared video's page is read only where a market has `videoLinks` on, as a made picture is only
 * where `imageGeneration` is (decision AC4; the audit of 2026-11-18, adapters-stacks-12): the
 * feature is part of the gate's decision, so turning it off stops the call before any adapter.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { defineAdapter } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { openGraphVideoLinkDefinition } from "@adapters/video-links/open-graph-video/definition";

function stackWith(videoLinks: boolean) {
  const reads: string[] = [];
  const fake: AdapterFor<"video-links"> = defineAdapter({
    // The real reader's declaration, under a name of its own.
    handling: {
      ...openGraphVideoLinkDefinition.handling,
      adapterId: "fake-video",
      port: "video-links",
    },
    create: () => ({
      handles: () => true,
      read: (request) => {
        reads.push(request.url);
        return Promise.reject(new Error("Not read in this test."));
      },
    }),
  });
  const stack = controlPlane.stacks["openai-direct"];
  const dev = controlPlane.markets.dev;
  if (!stack || !dev) throw new Error("The config is not what this expects.");
  const composition = createComposition({
    file: {
      ...controlPlane,
      stacks: {
        ...controlPlane.stacks,
        "openai-direct": { ...stack, "video-links": ["fake-video"] },
      },
      markets: {
        ...controlPlane.markets,
        dev: {
          ...dev,
          overrides: {},
          features: { ...dev.features, videoLinks },
        },
      },
    },
    registry: [...adapterRegistry, fake],
    production: false,
    readEnv: () => undefined,
  });
  return {
    reads,
    videoLinks: composition.stackFor("dev", { asDeployment: true }).videoLinks,
  };
}

const ctl = (): Ctl => ({
  market: "dev",
  signal: new AbortController().signal,
});
const url = "https://video.example/reel/1";
const asked = { url, maxVideoBytes: 0, maxTranscriptChars: 100 };

describe("a shared video's page", () => {
  it("is refused before any adapter runs where the market has videoLinks off", async () => {
    const { reads, videoLinks } = stackWith(false);
    await expect(videoLinks.read(asked, ctl())).rejects.toMatchObject({
      code: "chain.empty",
    });
    expect(reads).toEqual([]);
  });

  it("reaches the adapter where videoLinks is on", async () => {
    const { reads, videoLinks } = stackWith(true);
    await expect(videoLinks.read(asked, ctl())).rejects.toThrow(
      "Not read in this test."
    );
    expect(reads).toEqual([url]);
  });
});
