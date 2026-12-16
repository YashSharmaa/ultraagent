import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { serverDiskAnchorDefinition } from "./definition";

const made: string[] = [];
/** A folder as the host's volume leaves it: the app's own, open to nobody else. */
function volume(prefix: string) {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  chmodSync(folder, 0o700);
  made.push(folder);
  return folder;
}

afterAll(() => {
  for (const folder of made) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const contractFolder = volume("server-anchor-contract-");

describeAdapterContract("server-disk", {
  definition: serverDiskAnchorDefinition,
  env: { AUDIT_ANCHOR_SERVER_DIR: contractFolder },
  noVendor:
    "A folder on this server's own disk, outside the database. Nothing goes over a network.",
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

const ctl = { market: "deployment", signal: new AbortController().signal };
const portIn = (folder: string | undefined) =>
  serverDiskAnchorDefinition.create({
    env: folder === undefined ? {} : { AUDIT_ANCHOR_SERVER_DIR: folder },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
const body = new TextEncoder().encode('{"seq":1}');
const options = { retainUntil: "2033-01-01T00:00:00.000Z" };

describe("the server's own anchor", () => {
  it("is allowed in production, needs its folder named, and says what it cannot protect against", () => {
    expect(serverDiskAnchorDefinition.devOnly).toBe(false);
    expect(serverDiskAnchorDefinition.requiredEnv).toEqual([
      "AUDIT_ANCHOR_SERVER_DIR",
    ]);
    const note = serverDiskAnchorDefinition.handling.atRest.note ?? "";
    expect(note).toContain(
      "Kept on this server, outside the database; no copy off the server."
    );
    expect(note).toContain(
      "not the loss of this server or a change by someone with root on it"
    );
  });

  it("writes a key once, never again with the same bytes or others, and leaves it read-only", async () => {
    const folder = volume("server-anchor-once-");
    const port = portIn(folder);
    await port.put("checkpoints/a/000000000001.json", body, options, ctl);
    await expect(
      port.put("checkpoints/a/000000000001.json", body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.already_there" });
    await expect(
      port.put(
        "checkpoints/a/000000000001.json",
        new TextEncoder().encode('{"seq":2}'),
        options,
        ctl
      )
    ).rejects.toMatchObject({ code: "anchor.already_there" });
    const path = join(folder, "checkpoints/a/000000000001.json");
    expect(statSync(path).mode & 0o222).toBe(0);
    expect(
      new TextDecoder().decode(
        await port.get("checkpoints/a/000000000001.json", ctl)
      )
    ).toBe('{"seq":1}');
    // Nothing is left waiting, and what waits is never a key.
    expect(readdirSync(join(folder, ".waiting"))).toEqual([]);
  });

  it("refuses a key whose file is there already from elsewhere, and leaves that file as it was", async () => {
    const folder = volume("server-anchor-there-");
    const port = portIn(folder);
    await port.put("checkpoints/b/000000000001.json", body, options, ctl);
    await writeFile(join(folder, "checkpoints/b/000000000002.json"), "other", {
      mode: 0o440,
    });
    await expect(
      port.put("checkpoints/b/000000000002.json", body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.already_there" });
    expect(
      new TextDecoder().decode(
        await port.get("checkpoints/b/000000000002.json", ctl)
      )
    ).toBe("other");
  });

  it("reads back what it wrote and lists in order, and never lists what waits", async () => {
    const folder = volume("server-anchor-list-");
    const port = portIn(folder);
    await port.put("checkpoints/c/000000000002.json", body, options, ctl);
    await port.put("checkpoints/c/000000000001.json", body, options, ctl);
    await port.put("erasures/c/000000000000.json", body, options, ctl);
    expect(await port.list("checkpoints", ctl)).toEqual([
      "checkpoints/c/000000000001.json",
      "checkpoints/c/000000000002.json",
    ]);
    expect(await port.list("checkpoints/none", ctl)).toEqual([]);
    expect(await port.get("checkpoints/c/999.json", ctl)).toBeUndefined();
  });

  it("writes nothing when its folder is missing, unnamed or open to everyone", async () => {
    const missing = join(volume("server-anchor-gone-"), "not-mounted");
    await expect(
      portIn(missing).put("checkpoints/d/1.json", body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.store_missing" });
    await expect(
      portIn(missing).list("checkpoints", ctl)
    ).rejects.toMatchObject({ code: "anchor.store_missing" });
    await expect(
      portIn(missing).get("checkpoints/d/1.json", ctl)
    ).rejects.toMatchObject({ code: "anchor.store_missing" });
    await expect(
      portIn(undefined).put("checkpoints/d/1.json", body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.not_configured" });
    await expect(
      portIn("relative/folder").put("checkpoints/d/1.json", body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.not_configured" });
    const open = volume("server-anchor-open-");
    chmodSync(open, 0o777);
    await expect(
      portIn(open).put("checkpoints/d/1.json", body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.store_open" });
    expect(readdirSync(open)).toEqual([]);
  });

  // Root reads any folder, so this is shown as the image's own user, as on the host.
  it.skipIf(process.getuid?.() === 0)(
    "writes and reads nothing in a folder this process cannot use, and says so as the store's own refusal",
    async () => {
      // A folder Docker or a person left as another account's, closed to everyone else: the app
      // cannot list, read or write it, and verify has to record that, not stop on it (OPH34).
      const closed = volume("server-anchor-closed-");
      chmodSync(closed, 0o000);
      try {
        await expect(
          portIn(closed).put("checkpoints/e/1.json", body, options, ctl)
        ).rejects.toMatchObject({ code: "anchor.store_not_ours" });
        await expect(
          portIn(closed).list("checkpoints", ctl)
        ).rejects.toMatchObject({ code: "anchor.store_not_ours" });
        await expect(
          portIn(closed).get("checkpoints/e/1.json", ctl)
        ).rejects.toMatchObject({ code: "anchor.store_not_ours" });
      } finally {
        chmodSync(closed, 0o700);
      }
      expect(readdirSync(closed)).toEqual([]);
    }
  );

  it("refuses a key that climbs out of its folder or into what waits", async () => {
    const port = portIn(volume("server-anchor-keys-"));
    for (const key of [
      "../outside.json",
      "checkpoints/../../outside.json",
      ".waiting/x.json",
      "/etc/outside.json",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each key on its own.
      await expect(port.put(key, body, options, ctl)).rejects.toMatchObject({
        code: "anchor.bad_key",
      });
    }
  });
});
