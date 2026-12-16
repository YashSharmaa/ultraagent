/**
 * The code machine's image as the agent pins it is the one HX-C built and checked (HX40, HX50): the
 * id is copied into `agent/lib/compute/template.ts`, since agent code cannot read `deploy/`, and this
 * holds the copy to `deploy/sandbox-image/image.lock.json`. A runner that holds another build is
 * named by `COMPUTE_TEMPLATE`, and one that names no pinned image is refused, never run as a tag.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { isPinnedTemplate } from "@core/ports/compute";
import {
  builtCodeMachineTemplate,
  codeMachineTemplate,
} from "@agent/lib/compute/template";

const lockSchema = z.object({
  platforms: z.record(
    z.string(),
    z.object({ state: z.string(), imageId: z.string().optional() })
  ),
});

const lock = lockSchema.parse(
  JSON.parse(readFileSync("deploy/sandbox-image/image.lock.json", "utf8"))
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the code machine's image", () => {
  it("is the build the lock records, pinned by its digest", () => {
    const built = Object.values(lock.platforms).filter(
      (platform) => platform.state === "built"
    );
    expect(built.length).toBeGreaterThan(0);
    expect(built.map(({ imageId }) => `sha256:${imageId ?? ""}`)).toContain(
      builtCodeMachineTemplate
    );
    expect(isPinnedTemplate(builtCodeMachineTemplate)).toBe(true);
  });

  it("is that build unless COMPUTE_TEMPLATE names another pinned one", () => {
    vi.stubEnv("COMPUTE_TEMPLATE", "");
    expect(codeMachineTemplate()).toBe(builtCodeMachineTemplate);
    const other = `registry.example/sandbox@sha256:${"e".repeat(64)}`;
    vi.stubEnv("COMPUTE_TEMPLATE", other);
    expect(codeMachineTemplate()).toBe(other);
  });

  it("refuses a COMPUTE_TEMPLATE that is a tag, never running it", () => {
    vi.stubEnv("COMPUTE_TEMPLATE", "registry.example/sandbox:latest");
    expect(() => codeMachineTemplate()).toThrow(/pinned by digest/u);
  });
});
