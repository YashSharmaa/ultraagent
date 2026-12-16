/**
 * What every blob store has to do, run against each adapter on its real backing: a real
 * folder, or a fake server speaking the real wire format. The exploit keys come first in
 * spirit: a store that accepts one of these can be walked out of.
 */
import { describe, expect, it } from "vitest";
import type { BlobPort } from "@core/ports/blob";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

export const hostileBlobKeys: readonly string[] = [
  "../../etc/passwd",
  "a/../../b",
  "a/..",
  "..",
  ".",
  "/etc/passwd",
  "a//b",
  "a/",
  "/a",
  "a\\b",
  "..\\..\\windows",
  "%2e%2e/secret",
  "a/%2e%2e/%2e%2e/secret",
  "a\u0000b",
  "ａ/b",
  "A/b",
  "a b",
  "a.b",
  "a?b",
  "a#b",
  "",
  "x".repeat(513),
];

async function refusesKey<TResult>(run: () => Promise<TResult>) {
  const outcome = await run().then(
    () => "accepted",
    (cause: unknown) =>
      cause instanceof PortError ? cause.code : "threw something else"
  );
  expect(outcome).toBe("blob.invalid_key");
}

export function describeBlobBehaviour(
  name: string,
  makePort: () => BlobPort | Promise<BlobPort>
) {
  describe(`${name} as a blob store`, () => {
    it("gives back exactly the bytes it was given, over and over", async () => {
      const port = await makePort();
      const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 251);
      await port.put("behaviour/round", bytes, { mediaType: "image/png" }, ctl);
      expect(await port.get("behaviour/round", ctl)).toEqual(bytes);
      await port.put("behaviour/round", new Uint8Array([9]), {}, ctl);
      expect(await port.get("behaviour/round", ctl)).toEqual(
        new Uint8Array([9])
      );
    });

    it("says nothing is there rather than throwing", async () => {
      const port = await makePort();
      expect(await port.get("behaviour/nothing-here", ctl)).toBeUndefined();
      await port.delete("behaviour/nothing-here", ctl);
      expect(await port.list("behaviour-empty", ctl)).toEqual([]);
      expect(await port.deletePrefix("behaviour-empty", ctl)).toBe(0);
    });

    it("deletes one object and leaves its neighbour", async () => {
      const port = await makePort();
      await port.put("one/a", new Uint8Array([1]), {}, ctl);
      await port.put("one/b", new Uint8Array([2]), {}, ctl);
      await port.delete("one/a", ctl);
      expect(await port.get("one/a", ctl)).toBeUndefined();
      expect(await port.get("one/b", ctl)).toEqual(new Uint8Array([2]));
    });

    it("lists whole segments, so one session never sees another's files", async () => {
      const port = await makePort();
      await port.put("session-1/a", new Uint8Array([1]), {}, ctl);
      await port.put("session-1/deep/er/b", new Uint8Array([2, 2]), {}, ctl);
      await port.put("session-10/c", new Uint8Array([3]), {}, ctl);
      const listed = await port.list("session-1", ctl);
      expect(listed.map((entry) => entry.key).toSorted()).toEqual([
        "session-1/a",
        "session-1/deep/er/b",
      ]);
      expect(listed.find((entry) => entry.key.endsWith("/b"))?.bytes).toBe(2);
      for (const entry of listed) {
        expect(entry.modifiedAt).toBeGreaterThan(0);
      }
    });

    it("purges everything beneath a prefix, and nothing else, and can do it twice", async () => {
      const port = await makePort();
      await port.put("purge-a/one", new Uint8Array([1]), {}, ctl);
      await port.put("purge-a/two/three", new Uint8Array([2]), {}, ctl);
      await port.put("purge-ab/keep", new Uint8Array([3]), {}, ctl);
      expect(await port.deletePrefix("purge-a", ctl)).toBe(2);
      expect(await port.deletePrefix("purge-a", ctl)).toBe(0);
      expect(await port.get("purge-a/one", ctl)).toBeUndefined();
      expect(await port.get("purge-a/two/three", ctl)).toBeUndefined();
      expect(await port.get("purge-ab/keep", ctl)).toEqual(new Uint8Array([3]));
    });

    it.each(
      hostileBlobKeys.map((key) => [JSON.stringify(key).slice(0, 40), key])
    )("refuses the key %s for every operation", async (_label, key = "") => {
      expect.assertions(5);
      const port = await makePort();
      await refusesKey(() => port.put(key, new Uint8Array([1]), {}, ctl));
      await refusesKey(() => port.get(key, ctl));
      await refusesKey(() => port.delete(key, ctl));
      await refusesKey(() => port.list(key, ctl));
      await refusesKey(() => port.deletePrefix(key, ctl));
    });
  });
}
