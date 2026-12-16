/**
 * How files reach the framework by link: on a real folder through the real gate. These
 * are the guarantees that keep a photo out of the database and in its own conversation.
 */
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { Ctl } from "@core/ports/common";
import { PortError } from "@core/ports/common";
import { notDeliveredWords } from "@core/media/notes";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const harness = vi.hoisted(() => ({ root: "" }));

vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: (market: string, options: { readonly asDeployment?: boolean }) =>
      createComposition({
        file: controlPlane,
        registry: adapterRegistry,
        production: false,
        readEnv: (name) =>
          name === "BLOB_LOCAL_DIR" ? harness.root : undefined,
      }).stackFor(market, options),
  },
}));

const { fetchUpload, releaseUploads, sessionEndUploadSweep, stageUploads } =
  await import("../uploads");
const { productionComposition } = await import("@compose/production");

const ctl: Ctl = {
  market: "dev",
  signal: new AbortController().signal,
  correlationHash: "abcdefabcdefabcd",
};
const photo = {
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]),
  mediaType: "image/jpeg",
  filename: "image-1.jpg",
};

function store() {
  return productionComposition.stackFor("dev", { asDeployment: true }).blob;
}

function authFor(conversationId: string, turnKey = "turn-1") {
  return {
    current: messagingAuth({
      userId: "u",
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId },
      market: "dev",
      route: "chat",
      turnKey,
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
    }),
  };
}

function askAs(conversationId: string, url: string) {
  return fetchUpload(url, {
    state: {},
    // SAFETY: The attributes are what the code under test reads, and the rest is framework detail.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A session here needs only its auth.
    session: { auth: authFor(conversationId) } as never,
  });
}

function filesUnder(folder: string) {
  return existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
    : [];
}

let scratch = "";

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "uploads-"));
  harness.root = join(scratch, "store");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("staging a file for the framework", () => {
  it("puts the bytes in the store and gives the framework only a link", async () => {
    const { parts, notes } = await stageUploads(
      [photo],
      { conversationId: "c1", turnKey: "turn-1" },
      store(),
      ctl
    );
    expect(notes).toEqual([]);
    expect(parts).toHaveLength(1);
    const [part] = parts;
    expect(part?.mediaType).toBe("image/jpeg");
    expect(part?.filename).toBe("image-1.jpg");
    expect(part?.data).toBeInstanceOf(URL);
    // Nothing of the file, and nothing a name could carry, is in the link.
    expect(part?.data.href).toMatch(
      /^media-upload:uploads\/[0-9a-f]{32}\/[0-9a-f]{32}\/[0-9a-f]{32}$/u
    );
    expect(filesUnder(harness.root)).toHaveLength(1);
  });

  it("makes every link different, so one cannot be worked out from another", async () => {
    const { parts } = await stageUploads(
      [photo, photo],
      { conversationId: "c1", turnKey: "turn-1" },
      store(),
      ctl
    );
    expect(parts[0]?.data.href).not.toBe(parts[1]?.data.href);
  });

  it("tells the model about a file the store would not take, and keeps the others", async () => {
    let calls = 0;
    const flaky = {
      put: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new PortError("blob.status", "503"))
          : Promise.resolve();
      },
    };
    const { parts, notes } = await stageUploads(
      [photo, photo],
      { conversationId: "c1", turnKey: "turn-1" },
      flaky,
      ctl
    );
    expect(parts).toHaveLength(1);
    expect(notes).toHaveLength(1);
    // The media pipeline's pending note, its words as it made them (PRG163).
    expect(notes[0]?.words).toContain(notDeliveredWords);
  });
});

describe("handing a file over", () => {
  async function staged(conversationId = "c1") {
    const { parts } = await stageUploads(
      [photo],
      { conversationId, turnKey: "turn-1" },
      store(),
      ctl
    );
    return parts[0]?.data.href ?? "";
  }

  it("gives the bytes back to the conversation that sent them", async () => {
    const result = await askAs("c1", await staged());
    expect(result).toEqual({ bytes: Buffer.from(photo.bytes) });
  });

  it("leaves a link that is not its own to the framework", async () => {
    expect(await askAs("c1", "https://example.com/x.png")).toBeNull();
    expect(await askAs("c1", "channel-file:1/0")).toBeNull();
  });

  it("refuses another conversation, even with the exact link", async () => {
    const link = await staged("c1");
    await expect(askAs("c2", link)).rejects.toThrow(/another conversation/u);
  });

  it("refuses a caller it cannot place", async () => {
    await expect(fetchUpload(await staged(), undefined)).rejects.toThrow(
      /another conversation/u
    );
  });

  it.each([
    "media-upload:../../etc/passwd",
    "media-upload:uploads/../../secret",
    "media-upload:",
    "media-upload:/etc/passwd",
    "media-upload:UPLOADS/A",
    "media-upload:uploads%2f..%2f..",
  ])("refuses %s before going near the store", async (url) => {
    await expect(askAs("c1", url)).rejects.toThrow(/another conversation/u);
  });

  // The right conversation at the start of it, and somewhere else by the end.
  it("refuses a link that climbs out of its own conversation", async () => {
    const link = await staged("c1");
    const prefix = link
      .slice("media-upload:".length)
      .split("/")
      .slice(0, 2)
      .join("/");
    await expect(
      askAs("c1", `media-upload:${prefix}/../../secret`)
    ).rejects.toThrow(/another conversation/u);
    await expect(askAs("c1", `media-upload:${prefix}//secret`)).rejects.toThrow(
      /another conversation/u
    );
  });

  it("says when the bytes are gone, without an upstream detail", async () => {
    const link = await staged();
    await releaseUploads({
      conversationId: "c1",
      turnKey: "turn-1",
      market: "dev",
    });
    await expect(askAs("c1", link)).rejects.toThrow(/no longer available/u);
  });
});

describe("cleaning up", () => {
  it("drops a settled turn's uploads, and no other turn's", async () => {
    const keep = await stageUploads(
      [photo],
      { conversationId: "c1", turnKey: "turn-2" },
      store(),
      ctl
    );
    await stageUploads(
      [photo],
      { conversationId: "c1", turnKey: "turn-1" },
      store(),
      ctl
    );
    expect(filesUnder(harness.root)).toHaveLength(2);
    await releaseUploads({
      conversationId: "c1",
      turnKey: "turn-1",
      market: "dev",
    });
    expect(filesUnder(harness.root)).toHaveLength(1);
    expect(await askAs("c1", keep.parts[0]?.data.href ?? "")).toEqual({
      bytes: Buffer.from(photo.bytes),
    });
  });

  it("at a session's end, takes what a crash left and spares a message on its way in", async () => {
    await stageUploads(
      [photo],
      { conversationId: "c1", turnKey: "crashed-turn" },
      store(),
      ctl
    );
    const [crashed = ""] = filesUnder(harness.root);
    const longAgo = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(crashed, longAgo, longAgo);
    const fresh = await stageUploads(
      [photo],
      { conversationId: "c1", turnKey: "new-turn" },
      store(),
      ctl
    );
    // SAFETY: The attributes are what the code under test reads, and the rest is framework detail.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A session here needs only its auth.
    await sessionEndUploadSweep(authFor("c1") as never, "dev", undefined);
    expect(filesUnder(harness.root)).toHaveLength(1);
    expect(existsSync(crashed)).toBe(false);
    expect(await askAs("c1", fresh.parts[0]?.data.href ?? "")).toEqual({
      bytes: Buffer.from(photo.bytes),
    });
  });

  it("never throws from a release, whatever the store is doing", async () => {
    await expect(
      releaseUploads({
        conversationId: "c1",
        turnKey: "t",
        market: "no-such-market",
      })
    ).resolves.toBeUndefined();
  });
});
