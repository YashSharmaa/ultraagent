/**
 * A pasted link to one of the app's pages finds its share picture from the deployment's own public
 * address, not from a fixed one (cold audit 254): behind a tunnel the picture is
 * `https://app.example.com/brand/share.jpg`, which that host serves; with none, no picture at all.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the app's metadata base", () => {
  it("is this deployment's public address", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://app.example.com");
    const { generateMetadata } = await import("../layout");
    expect(String(generateMetadata().metadataBase)).toBe(
      "https://app.example.com/"
    );
  });

  it("is not set, and names no share picture, where the deployment has no public address", async () => {
    vi.resetModules();
    vi.doMock("@shared/environment/origin", () => ({
      publicWebOrigin: () => undefined,
    }));
    const { generateMetadata } = await import("../layout");
    const metadata = generateMetadata();
    expect(metadata.metadataBase).toBeUndefined();
    expect(JSON.stringify(metadata)).not.toContain("share.jpg");
  });
});
