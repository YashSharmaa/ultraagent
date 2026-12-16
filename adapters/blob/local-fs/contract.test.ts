import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { localFsDefinition } from "./definition";

const folder = mkdtempSync(join(tmpdir(), "blob-contract-"));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describeAdapterContract("local-fs", {
  definition: localFsDefinition,
  env: { BLOB_LOCAL_DIR: folder },
  noVendor: "A folder on this machine. Nothing goes over a network.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.put("contract/one", new Uint8Array([1]), {}, ctl);
    await port.get("contract/one", ctl);
    await port.list("contract", ctl);
    await port.copy("contract/one", "held/contract/one", ctl);
    await port.delete("contract/one", ctl);
    await port.deletePrefix("contract", ctl);
  },
});

// A legal hold's copy (C3A5): the store's own copy, whole, with the original left where it was.
describe("local-fs copy", () => {
  const ctl = { market: "dev", signal: new AbortController().signal };
  const port = localFsDefinition.create({
    env: { BLOB_LOCAL_DIR: folder },
    fetch: () => Promise.reject(new Error("A folder needs no network.")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });

  it("copies an object to another key and leaves the original", async () => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 251);
    await port.put("uploads/held-chat/a", bytes, {}, ctl);
    await port.copy("uploads/held-chat/a", "held/uploads/held-chat/a", ctl);
    expect(await port.get("held/uploads/held-chat/a", ctl)).toEqual(bytes);
    expect(await port.get("uploads/held-chat/a", ctl)).toEqual(bytes);
  });

  it("says when there is nothing to copy", async () => {
    await expect(
      port.copy("uploads/nobody/a", "held/uploads/nobody/a", ctl)
    ).rejects.toMatchObject({ code: "blob.not_found" });
    expect(await port.get("held/uploads/nobody/a", ctl)).toBeUndefined();
  });
});
