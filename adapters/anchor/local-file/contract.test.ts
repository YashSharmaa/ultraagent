import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { localFileAnchorDefinition } from "./definition";

const folder = mkdtempSync(join(tmpdir(), "anchor-contract-"));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describeAdapterContract("local-file", {
  definition: localFileAnchorDefinition,
  env: { AUDIT_ANCHOR_DIR: folder },
  noVendor: "A folder on this machine. Nothing goes over a network.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.put(
      "checkpoints/contract/000000000001.json",
      new TextEncoder().encode("{}"),
      { retainUntil: "2033-01-01T00:00:00.000Z" },
      ctl
    );
    await port.get("checkpoints/contract/000000000001.json", ctl);
    await port.list("checkpoints/contract", ctl);
  },
});

describe("the local anchor", () => {
  const ctl = { market: "dev", signal: new AbortController().signal };
  const dir = mkdtempSync(join(tmpdir(), "anchor-behaviour-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const port = localFileAnchorDefinition.create({
    env: { AUDIT_ANCHOR_DIR: dir },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
  const body = new TextEncoder().encode('{"seq":1}');
  const options = { retainUntil: "2033-01-01T00:00:00.000Z" };

  it("writes a key once and never again, and leaves the file read-only", async () => {
    await port.put("checkpoints/a/000000000001.json", body, options, ctl);
    await expect(
      port.put("checkpoints/a/000000000001.json", body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.already_there" });
    const mode = statSync(join(dir, "checkpoints/a/000000000001.json")).mode;
    expect(mode & 0o222).toBe(0);
  });

  it("reads back what it wrote and lists in order", async () => {
    await port.put("checkpoints/b/000000000002.json", body, options, ctl);
    await port.put("checkpoints/b/000000000001.json", body, options, ctl);
    expect(await port.list("checkpoints/b", ctl)).toEqual([
      "checkpoints/b/000000000001.json",
      "checkpoints/b/000000000002.json",
    ]);
    expect(
      new TextDecoder().decode(
        await port.get("checkpoints/b/000000000002.json", ctl)
      )
    ).toBe('{"seq":1}');
    expect(await port.get("checkpoints/b/999.json", ctl)).toBeUndefined();
  });

  it("refuses a key that climbs out of its folder", async () => {
    await expect(
      port.put("../outside.json", body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.bad_key" });
  });
});
