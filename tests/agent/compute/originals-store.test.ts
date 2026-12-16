/**
 * Their files kept as they came, under their conversation, for code (decision HX14): written once
 * by hash, listed newest first, read back only when every byte still hashes to what was kept, and
 * gone after their days. An upload link's file lands in parts and is sealed by its hash (HX19).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localFsDefinition } from "@adapters/blob/local-fs/definition";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { originalFormatOf } from "@core/media/originals";
import {
  findOriginal,
  forgetOriginalsOf,
  keepTheirOriginals,
  listOriginals,
  originalsPrefixOf,
  originalStream,
  partKey,
  readOriginal,
  sealUpload,
  uploadFolder,
} from "@agent/lib/media/originals";

// What they chose to keep is the rights layer's (RR13, RR14), read from the database; these keep
// files for someone who chose nothing and is not in incognito.
vi.mock("@agent/lib/rights/keeping", () => ({
  whatTheyKeep: () => Promise.resolve({ anything: true, recordings: true }),
}));

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const day = 86_400_000;
const text = (value: string) => new TextEncoder().encode(value);

let root: string;
let store: BlobPort;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "originals-"));
  store = localFsDefinition.create({
    env: { BLOB_LOCAL_DIR: root },
    fetch: () => Promise.reject(new Error("no network")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const csv = text("date,amount\n2026-01-01,4\n");
const held = (bytes: Uint8Array, name: string, index = 0) => ({
  index,
  bytes,
  format: originalFormatOf(bytes, { name }),
});

async function streamed(stream: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A stream is read in order.
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

describe("keeping their files", () => {
  it("keeps each under the conversation by its hash, with a note naming it", async () => {
    const kept = await keepTheirOriginals(
      [held(csv, "export.csv")],
      { conversationId: "c-1" },
      store,
      ctl
    );
    expect(kept.kept).toHaveLength(1);
    const [file] = kept.kept;
    expect(file?.name).toMatch(/^sheet-[0-9a-f]{10}\.csv$/u);
    expect(file?.folder.startsWith(`${originalsPrefixOf("c-1")}/f`)).toBe(true);
    // The media pipeline's pending note, its words as it made them (PRG163).
    expect(kept.note?.words).toContain(file?.name);
    // Nothing in a key names the file, the conversation or the person.
    const keys = (await store.list("originals", ctl)).map((entry) => entry.key);
    expect(keys.join(" ")).not.toMatch(/export|csv|c-1/u);
  });

  it("lists only this conversation's, newest first, and finds one by its name", async () => {
    await keepTheirOriginals(
      [held(csv, "a.csv")],
      { conversationId: "c-1" },
      store,
      ctl,
      1000
    );
    await keepTheirOriginals(
      [held(text("x,y\n"), "b.csv")],
      { conversationId: "c-1" },
      store,
      ctl,
      2000
    );
    await keepTheirOriginals(
      [held(text("other"), "c.txt")],
      { conversationId: "c-2" },
      store,
      ctl,
      3000
    );
    const listed = await listOriginals("c-1", store, ctl, 5000);
    expect(listed.map((file) => file.keptAt)).toEqual([2000, 1000]);
    const name = listed[1]?.name ?? "";
    expect((await findOriginal("c-1", name, store, ctl, 5000))?.sha256).toBe(
      listed[1]?.sha256
    );
    expect(await findOriginal("c-2", name, store, ctl, 5000)).toBeUndefined();
  });

  it("reads one back byte for byte, and refuses bytes that no longer hash to it", async () => {
    const [file] = (
      await keepTheirOriginals(
        [held(csv, "a.csv")],
        { conversationId: "c-1" },
        store,
        ctl
      )
    ).kept;
    if (!file) throw new Error("not kept");
    expect(Buffer.from(await readOriginal(file, store, ctl))).toEqual(
      Buffer.from(csv)
    );
    await store.put(
      `${file.folder}/b`,
      text("date,amount\n2026-01-01,999\n"),
      {},
      ctl
    );
    await expect(readOriginal(file, store, ctl)).rejects.toMatchObject({
      why: "changed",
    });
    await store.delete(`${file.folder}/b`, ctl);
    await expect(
      streamed(originalStream(file, store, ctl))
    ).rejects.toMatchObject({ why: "gone" });
  });

  it("never hands out what is past its days, whether or not the reaper has reached it", async () => {
    const now = Date.now();
    await keepTheirOriginals(
      [held(csv, "a.csv")],
      { conversationId: "c-1" },
      store,
      ctl,
      now - 8 * day
    );
    expect(await listOriginals("c-1", store, ctl, now)).toEqual([]);
    // Deleting it is the workspace's reaper's, which leaves alone what a legal hold keeps.
    expect(await store.list(originalsPrefixOf("c-1"), ctl)).toHaveLength(2);
  });
});

describe("taking back what was kept for messages that held a card (SXR3I-29)", () => {
  it("takes every file kept for those messages, and leaves every other", async () => {
    await keepTheirOriginals(
      [held(csv, "a.csv")],
      { conversationId: "c-1", messageIds: ["11"] },
      store,
      ctl
    );
    await keepTheirOriginals(
      [held(text("x,y\n"), "b.csv")],
      { conversationId: "c-1", messageIds: ["12"] },
      store,
      ctl
    );
    // Kept before the messages were written down: nothing says it was these.
    await keepTheirOriginals(
      [held(text("older"), "c.txt")],
      { conversationId: "c-1" },
      store,
      ctl
    );
    await keepTheirOriginals(
      [held(text("theirs elsewhere"), "d.txt")],
      { conversationId: "c-2", messageIds: ["11"] },
      store,
      ctl
    );
    expect(await forgetOriginalsOf("c-1", ["11", "99"], store, ctl)).toBe(1);
    const left = await listOriginals("c-1", store, ctl);
    expect(left.map((file) => file.messageIds ?? [])).toEqual(
      expect.arrayContaining([["12"], []])
    );
    expect(left).toHaveLength(2);
    expect(await listOriginals("c-2", store, ctl)).toHaveLength(1);
  });

  it("takes nothing when no message is named", async () => {
    await keepTheirOriginals(
      [held(csv, "a.csv")],
      { conversationId: "c-1", messageIds: ["11"] },
      store,
      ctl
    );
    expect(await forgetOriginalsOf("c-1", [], store, ctl)).toBe(0);
    expect(await listOriginals("c-1", store, ctl)).toHaveLength(1);
  });
});

/** A text file's format, whatever its first bytes. */
function asText(head: Uint8Array) {
  return originalFormatOf(head, { name: "a.txt" });
}

describe("a file through the upload link", () => {
  it("is sealed by the hash of its parts in order, and reads back whole", async () => {
    const folder = uploadFolder("c-1");
    const parts = [
      text("date,amount\n"),
      text("2026-01-01,4\n"),
      text("2026-01-02,5\n"),
    ];
    await Promise.all(
      parts.map((part, index) =>
        store.put(partKey(folder, index), part, {}, ctl)
      )
    );
    const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
    const sealed = await sealUpload(
      {
        folder,
        parts: parts.length,
        bytes: total,
        formatOf: (head) => originalFormatOf(head, { name: "big.csv" }),
      },
      store,
      ctl
    );
    expect(sealed).toMatchObject({
      source: "link",
      parts: 3,
      bytes: total,
      kind: "sheet",
    });
    const found = await findOriginal("c-1", sealed?.name ?? "", store, ctl);
    if (!found) throw new Error("not found");
    expect(
      Buffer.from(await streamed(originalStream(found, store, ctl))).toString()
    ).toBe("date,amount\n2026-01-01,4\n2026-01-02,5\n");
  });

  it("is not sealed when a part is missing or the sizes do not add up", async () => {
    const folder = uploadFolder("c-1");
    await store.put(partKey(folder, 0), text("abc"), {}, ctl);
    expect(
      await sealUpload(
        { folder, parts: 2, bytes: 3, formatOf: asText },
        store,
        ctl
      )
    ).toBeUndefined();
    expect(
      await sealUpload(
        { folder, parts: 1, bytes: 4, formatOf: asText },
        store,
        ctl
      )
    ).toBeUndefined();
    expect(await listOriginals("c-1", store, ctl)).toEqual([]);
  });
});
