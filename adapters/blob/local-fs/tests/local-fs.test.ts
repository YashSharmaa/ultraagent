import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  describeBlobBehaviour,
  hostileBlobKeys,
} from "@tests/helpers/blob-behaviour";
import type { Ctl } from "@core/ports/common";
import { localFsDefinition } from "../definition";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

function storeIn(root: string) {
  return localFsDefinition.create({
    env: { BLOB_LOCAL_DIR: root },
    fetch: () => Promise.reject(new Error("A folder needs no network.")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
}

const scratch: string[] = [];

function freshRoot() {
  const folder = mkdtempSync(join(tmpdir(), "blob-local-"));
  scratch.push(folder);
  return join(folder, "store");
}

afterAll(() => {
  for (const folder of scratch)
    rmSync(folder, { recursive: true, force: true });
});

describeBlobBehaviour("local-fs", () => storeIn(freshRoot()));

describe("the local folder", () => {
  it("cannot be walked out of, whatever the key", async () => {
    const root = freshRoot();
    const port = storeIn(root);
    await port.put("inside/ok", new Uint8Array([1]), {}, ctl);
    const beside = join(dirname(root), "outside.txt");
    writeFileSync(beside, "secret");
    const before = readdirSync(dirname(root)).toSorted();

    const results = await Promise.allSettled(
      hostileBlobKeys.flatMap((key) => [
        port.put(key, new Uint8Array([7]), {}, ctl),
        port.delete(key, ctl),
        port.deletePrefix(key, ctl),
      ])
    );

    expect(results.every((result) => result.status === "rejected")).toBe(true);
    expect(readdirSync(dirname(root)).toSorted()).toEqual(before);
    expect(existsSync(beside)).toBe(true);
    expect(existsSync("/etc/passwd.tmp")).toBe(false);
  });

  it("keeps files private to this user", async () => {
    const root = freshRoot();
    await storeIn(root).put("private/file", new Uint8Array([1]), {}, ctl);
    const mode = statSync(join(root, "private", "file")).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("leaves no partial file behind and lists none", async () => {
    const root = freshRoot();
    const port = storeIn(root);
    await port.put("atomic/file", new Uint8Array(1024), {}, ctl);
    expect(readdirSync(join(root, "atomic"))).toEqual(["file"]);
    expect((await port.list("atomic", ctl)).map((e) => e.key)).toEqual([
      "atomic/file",
    ]);
  });

  it("can be purged by two replicas at once, while a third lists it", async () => {
    const port = storeIn(freshRoot());
    /* oxlint-disable eslint/no-await-in-loop -- Rounds of a race, one after the other. */
    for (let round = 0; round < 20; round += 1) {
      await Promise.all(
        Array.from({ length: 40 }, (_, index) =>
          port.put(
            `race/deep/file-${String(index)}`,
            new Uint8Array([1]),
            {},
            ctl
          )
        )
      );
      const [first, second, listed] = await Promise.all([
        port.deletePrefix("race", ctl),
        port.deletePrefix("race", ctl),
        port.list("race", ctl),
      ]);
      expect(first + second).toBeGreaterThanOrEqual(0);
      expect(listed.length).toBeLessThanOrEqual(40);
      expect(await port.list("race", ctl)).toEqual([]);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  });

  it("is refused in production, because other hosts could not reach it", () => {
    expect(localFsDefinition.devOnly).toBe(true);
  });
});
