/**
 * The web app's config in a lane's copy of the tree (scripts/lib/scratch-tree.ts). Seven lanes
 * patched it by the exact line `const nextConfig: NextConfig = {};`, and RAP9's
 * `{ images: { unoptimized: true } }` stopped all seven before their first scenario in the
 * v0.33.39 gate. One helper now adds the copy's keys to whatever the real object sets, and still
 * fails loudly where the object is truly gone. Pinned here against the real `next.config.ts`, so
 * the next edit of that file fails in seconds and not mid-gate.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchNextConfig } from "../../scripts/lib/scratch-tree";

const real = readFileSync(
  join(import.meta.dirname, "../../next.config.ts"),
  "utf8"
);
const moved = "next.config.ts has moved.";

describe("the copy's next.config.ts", () => {
  it("keeps what the real config sets (RAP9) and tells the bundler its root moved", () => {
    const copy = scratchNextConfig(real, { ignoreTypeErrors: true, moved });
    const line = copy
      .split("\n")
      .find((text) => text.startsWith("const nextConfig: NextConfig = {"));
    expect(line).toBe(
      `const nextConfig: NextConfig = { turbopack: { root: "/" }, outputFileTracingRoot: "/", typescript: { ignoreBuildErrors: true }, images: { unoptimized: true } };`
    );
    // Nothing else in the file changes.
    expect(copy.replace(line ?? "", "")).toBe(
      real.replace(
        "const nextConfig: NextConfig = { images: { unoptimized: true } };",
        ""
      )
    );
  });

  it("leaves type errors to the build where the lane keeps them", () => {
    const copy = scratchNextConfig(real, { ignoreTypeErrors: false, moved });
    expect(copy).toContain(
      `const nextConfig: NextConfig = { turbopack: { root: "/" }, outputFileTracingRoot: "/", images: { unoptimized: true } };`
    );
    expect(copy).not.toContain("ignoreBuildErrors");
  });

  it("reads an empty object, as the config stood before RAP9", () => {
    expect(
      scratchNextConfig("const nextConfig: NextConfig = {};\n", {
        ignoreTypeErrors: false,
        moved,
      })
    ).toBe(
      `const nextConfig: NextConfig = { turbopack: { root: "/" }, outputFileTracingRoot: "/" };\n`
    );
  });

  it("reads an object over several lines, nested and with a trailing comma", () => {
    const config = `const nextConfig: NextConfig = {\n  images: { unoptimized: true },\n  poweredByHeader: false,\n};\nexport default nextConfig;\n`;
    expect(scratchNextConfig(config, { ignoreTypeErrors: false, moved })).toBe(
      `const nextConfig: NextConfig = { turbopack: { root: "/" }, outputFileTracingRoot: "/", images: { unoptimized: true },\n  poweredByHeader: false };\nexport default nextConfig;\n`
    );
  });

  it("fails loudly, in the lane's own words, where the object is gone or twice", () => {
    const words = "The web app's config has moved.";
    for (const config of [
      "export default {};\n",
      "const nextConfig = {};\n",
      "const nextConfig: NextConfig = {};\nconst nextConfig: NextConfig = {};\n",
      "const nextConfig: NextConfig = { images: {",
    ]) {
      expect(() =>
        scratchNextConfig(config, { ignoreTypeErrors: true, moved: words })
      ).toThrow(words);
    }
  });

  it("refuses a real config that already sets a key the copy sets, which would override it", () => {
    for (const own of [
      `turbopack: { root: "." }`,
      `outputFileTracingRoot: "."`,
      `typescript: { ignoreBuildErrors: false }`,
    ]) {
      expect(() =>
        scratchNextConfig(`const nextConfig: NextConfig = { ${own} };\n`, {
          ignoreTypeErrors: true,
          moved,
        })
      ).toThrow(moved);
    }
  });
});
