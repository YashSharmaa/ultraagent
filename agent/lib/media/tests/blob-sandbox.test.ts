/**
 * The provider's lifecycle and connection on a real store, a folder on disk through the
 * real gate. Only the framework's `defineSandboxProvider` is stood in for, to hand this
 * test the implementation it would otherwise keep to itself.
 */
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SandboxConnection } from "eve/sandbox/provider";
import type * as providerModule from "eve/sandbox/provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { Ctl } from "@core/ports/common";
import { messagingAuth } from "@agent/lib/messaging/attributes";

type SessionState = Readonly<Record<string, string>>;

/** What `blob-sandbox.ts` gives the framework, as this test calls it. */
interface Lifecycle {
  start(
    context: ReturnType<typeof contextFor>,
    options: undefined,
    artifact: Readonly<Record<string, number>>
  ): Promise<{
    readonly connection: SandboxConnection;
    readonly state: { readonly prefix: string; readonly market: string };
  }>;
  resume(
    context: ReturnType<typeof contextFor>,
    artifact: Readonly<Record<string, number>>,
    state: SessionState
  ): Promise<SandboxConnection>;
  onSessionEnd(
    context: ReturnType<typeof contextFor>,
    state: SessionState | null,
    options: { readonly reason: string; readonly signal?: AbortSignal }
  ): Promise<void>;
  prepare(context: {
    readonly isEmpty: boolean;
    readonly files: { list(): Promise<readonly string[]> };
    log(message: string): void;
  }): Promise<Readonly<Record<string, number>>>;
}

interface ProviderDefinition {
  readonly name: string;
  environment(options: Readonly<Record<string, never>>): Lifecycle;
}

interface Harness {
  root: string;
  failReads: boolean;
  definition?: ProviderDefinition;
}

const harness = vi.hoisted((): Harness => ({ root: "", failReads: false }));

vi.mock("eve/sandbox/provider", async (importOriginal) => {
  const original = await importOriginal<typeof providerModule>();
  return {
    ...original,
    defineSandboxProvider: (definition: ProviderDefinition) => {
      harness.definition = definition;
      return { name: definition.name };
    },
  };
});

vi.mock("@compose/production", () => {
  const composition = () =>
    createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      readEnv: (name) => (name === "BLOB_LOCAL_DIR" ? harness.root : undefined),
    });
  return {
    productionComposition: {
      stackFor: (
        market: string,
        options: { readonly asDeployment?: boolean }
      ) => {
        const stack = composition().stackFor(market, options);
        return {
          ...stack,
          blob: {
            ...stack.blob,
            get: (key: string, ctl: Parameters<typeof stack.blob.get>[1]) =>
              harness.failReads
                ? Promise.reject(new Error("The store is down."))
                : stack.blob.get(key, ctl),
          },
        };
      },
    },
  };
});

const { blobKeyForPath } = await import("../blob-sandbox");
const { stageUploads } = await import("../uploads");
const { productionComposition } = await import("@compose/production");

function lifecycle() {
  if (!harness.definition) throw new Error("No provider was defined.");
  return harness.definition.environment({});
}

function contextFor(sessionId: string) {
  const conversation = { channel: "simulator", conversationId: "c" } as const;
  return {
    kind: "session" as const,
    storagePath: "",
    session: {
      id: sessionId,
      auth: {
        current: messagingAuth({
          userId: "u",
          channel: "simulator",
          conversationId: "conversation-1",
          conversation,
          market: "dev",
          route: "chat",
          turnKey: "turn-1",
          inboundId: 1n,
          subjectHash: "abcdefabcdefabcd",
        }),
      },
    },
  };
}

function filesUnder(folder: string) {
  return existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
    : [];
}

async function bytesOf(connection: SandboxConnection, path: string) {
  const found = await connection.readFile({ path });
  return found instanceof Uint8Array ? found : null;
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const attachment = "/workspace/.eve/attachments/abc123/image-1.jpg";

let scratch = "";

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "sandbox-"));
  harness.root = join(scratch, "store");
  harness.failReads = false;
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("where a path goes in the store", () => {
  it("hides a sender's file name, and keeps the nesting so a folder can go whole", () => {
    const key = blobKeyForPath(
      "attachments/prefix",
      "/workspace/.eve/attachments/abc/Sarah's passport.jpg"
    );
    expect(key).toMatch(/^attachments\/prefix(?:\/[0-9a-f]{32}){4}$/u);
    expect(key).not.toMatch(/sarah|passport/iu);
    const folder = blobKeyForPath(
      "attachments/prefix",
      "/workspace/.eve/attachments/abc"
    );
    expect(key?.startsWith(`${folder ?? "nothing"}/`)).toBe(true);
  });

  it.each([
    "/etc/passwd",
    "/workspace/../etc/passwd",
    "/workspace/a/../../etc/passwd",
    "/workspace/..",
    "/workspace",
    "/workspace/",
    "/workspace-evil/file",
    "../../etc/passwd",
    "/",
    "",
  ])("refuses %j", (path) => {
    expect(blobKeyForPath("attachments/prefix", path)).toBeUndefined();
  });

  it("collapses a detour that stays inside, to the same key as the plain path", () => {
    expect(blobKeyForPath("p", "/workspace/a/../b")).toBe(
      blobKeyForPath("p", "/workspace/b")
    );
  });
});

describe("the sandbox itself", () => {
  it("gives back what was written, after a resume on a fresh connection", async () => {
    const provider = lifecycle();
    const context = contextFor("session-a");
    const { connection, state } = await provider.start(context, undefined, {});
    await connection.writeFiles({
      files: [{ path: attachment, content: png }],
    });
    const resumed = await provider.resume(context, {}, state);
    expect(await bytesOf(resumed, attachment)).toEqual(png);
  });

  it("gives the same session the same sandbox, and another session a different one", async () => {
    const provider = lifecycle();
    const first = await provider.start(contextFor("session-a"), undefined, {});
    const again = await provider.start(contextFor("session-a"), undefined, {});
    const other = await provider.start(contextFor("session-b"), undefined, {});
    expect(again.state.prefix).toBe(first.state.prefix);
    expect(other.state.prefix).not.toBe(first.state.prefix);
    await first.connection.writeFiles({
      files: [{ path: attachment, content: png }],
    });
    expect(await bytesOf(again.connection, attachment)).toEqual(png);
    expect(await bytesOf(other.connection, attachment)).toBeNull();
  });

  it("names a session with something its id alone cannot produce", async () => {
    const { state } = await lifecycle().start(
      contextFor("session-a"),
      undefined,
      {}
    );
    expect(state.prefix).toMatch(/^attachments\/[0-9a-f]{32}$/u);
    expect(state.prefix).not.toContain("session-a");
  });

  it("says a missing file is missing, and that a path outside it is not its business", async () => {
    const { connection } = await lifecycle().start(
      contextFor("session-a"),
      undefined,
      {}
    );
    expect(await connection.readFile({ path: attachment })).toBeNull();
    await expect(connection.readFile({ path: "/etc/passwd" })).rejects.toThrow(
      /outside this sandbox/u
    );
    await expect(
      connection.writeFiles({
        files: [{ path: "/workspace/../../evil", content: png }],
      })
    ).rejects.toThrow(/outside this sandbox/u);
    await expect(
      connection.removePath({ path: "/etc/passwd", force: true })
    ).rejects.toThrow(/outside this sandbox/u);
  });

  it("never writes outside its store, whatever path a file claims", async () => {
    const { connection } = await lifecycle().start(
      contextFor("session-a"),
      undefined,
      {}
    );
    const beside = join(dirname(harness.root), "outside");
    writeFileSync(beside, "untouched");
    await connection
      .writeFiles({
        files: [
          { path: `/workspace/../${beside}`, content: png },
          { path: "/workspace/../../../../../../tmp/evil", content: png },
        ],
      })
      .catch(() => undefined);
    await connection.writeFiles({
      files: [{ path: "/workspace/..%2f..%2fevil", content: png }],
    });
    expect(readdirSync(dirname(harness.root)).toSorted()).toEqual([
      "outside",
      "store",
    ]);
    // Whatever it was called, it is a hashed name inside the store.
    for (const file of filesUnder(harness.root)) {
      expect(file.startsWith(harness.root)).toBe(true);
      expect(file).not.toContain("evil");
    }
  });

  it("treats a store outage on a read as a missing file, so a turn survives it", async () => {
    const provider = lifecycle();
    const { connection } = await provider.start(
      contextFor("session-a"),
      undefined,
      {}
    );
    await connection.writeFiles({
      files: [{ path: attachment, content: png }],
    });
    harness.failReads = true;
    expect(await connection.readFile({ path: attachment })).toBeNull();
  });

  it("has no shell, and says so", async () => {
    const { connection } = await lifecycle().start(
      contextFor("session-a"),
      undefined,
      {}
    );
    await expect(
      connection.spawn({
        command: "cat /etc/passwd",
        env: {},
        workingDirectory: "/workspace",
      })
    ).rejects.toThrow(/no shell/u);
  });

  it("removes a file, a folder, and complains about nothing there only when asked to", async () => {
    const { connection } = await lifecycle().start(
      contextFor("session-a"),
      undefined,
      {}
    );
    const write = (path: string) =>
      connection.writeFiles({ files: [{ path, content: png }] });
    await write("/workspace/folder/a");
    await write("/workspace/folder/nested/b");
    await write("/workspace/keep");
    await connection.removePath({ path: "/workspace/folder/a" });
    expect(await bytesOf(connection, "/workspace/folder/a")).toBeNull();
    await connection.removePath({ path: "/workspace/folder", recursive: true });
    expect(await bytesOf(connection, "/workspace/folder/nested/b")).toBeNull();
    expect(await bytesOf(connection, "/workspace/keep")).toEqual(png);
    await connection.removePath({ path: "/workspace/nothing", force: true });
    await expect(
      connection.removePath({ path: "/workspace/nothing" })
    ).rejects.toThrow(/nothing at that path/u);
  });

  it("refuses to build a template it cannot hold", async () => {
    const prepare = (isEmpty: boolean, files: readonly string[]) =>
      lifecycle().prepare({
        isEmpty,
        files: { list: () => Promise.resolve(files) },
        log: () => undefined,
      });
    await expect(prepare(true, [])).resolves.toEqual({ version: 1 });
    await expect(prepare(false, ["notes.md"])).rejects.toThrow(
      /cannot seed workspace files/u
    );
  });

  it("builds over skills alone, as the root agent's are flat files loaded by name (FDX9)", async () => {
    const log = vi.fn<(message: string) => void>();
    await expect(
      lifecycle().prepare({
        isEmpty: false,
        files: { list: () => Promise.resolve([]) },
        log,
      })
    ).resolves.toEqual({ version: 1 });
    expect(log).toHaveBeenCalledTimes(1);
    // A skill folder with a file of its own would need a sandbox to read it, and this one has
    // none to give: every root skill stays one flat file. That is a `.md`, or a `.ts` whose text
    // code returns per person with no file to read (field round 2, B9's brand kit, TMK11), or whose
    // words are its seeds' with no file beside them (registry batch 3, PRG110).
    const skills = readdirSync("agent/skills", { withFileTypes: true });
    expect(skills.filter((entry) => !entry.isFile())).toEqual([]);
    expect(skills.filter((entry) => !/\.(?:md|ts)$/u.test(entry.name))).toEqual(
      []
    );
    for (const entry of skills.filter((each) => each.name.endsWith(".ts"))) {
      const source = readFileSync(`agent/skills/${entry.name}`, "utf8");
      expect(source).toMatch(/defineDynamic\(|registeredSkill\(/u);
      expect(source).not.toMatch(/\bgetSandbox\b|\bfiles:/u);
    }
  });

  it("will not resume on a state it cannot read", async () => {
    expect(() =>
      lifecycle().resume(contextFor("session-a"), {}, { nonsense: "true" })
    ).toThrow(/expected string/u);
  });
});

describe("the end of a session", () => {
  it("purges every byte of that session, and nobody else's, and can do it twice", async () => {
    const provider = lifecycle();
    const mine = contextFor("session-a");
    const theirs = contextFor("session-b");
    const a = await provider.start(mine, undefined, {});
    const b = await provider.start(theirs, undefined, {});
    await a.connection.writeFiles({
      files: [
        { path: attachment, content: png },
        {
          path: "/workspace/.eve/attachments/def/document-1.pdf",
          content: png,
        },
      ],
    });
    await b.connection.writeFiles({
      files: [{ path: attachment, content: png }],
    });
    expect(filesUnder(harness.root)).toHaveLength(3);

    await provider.onSessionEnd(mine, a.state, { reason: "completed" });
    expect(filesUnder(harness.root)).toHaveLength(1);
    expect(await bytesOf(a.connection, attachment)).toBeNull();
    expect(await bytesOf(b.connection, attachment)).toEqual(png);

    await provider.onSessionEnd(mine, a.state, { reason: "completed" });
    expect(filesUnder(harness.root)).toHaveLength(1);
  });

  it("finds a session's files even when the session never saved its state", async () => {
    const provider = lifecycle();
    const context = contextFor("session-a");
    const { connection } = await provider.start(context, undefined, {});
    await connection.writeFiles({
      files: [{ path: attachment, content: png }],
    });
    await provider.onSessionEnd(context, null, { reason: "failed" });
    expect(filesUnder(harness.root)).toEqual([]);
  });

  it("also takes the uploads a crash left in that conversation", async () => {
    const provider = lifecycle();
    const context = contextFor("session-a");
    const { state } = await provider.start(context, undefined, {});
    const store = productionComposition.stackFor("dev", {
      asDeployment: true,
    }).blob;
    const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
    await stageUploads(
      [{ bytes: png, mediaType: "image/png", filename: "image-1.png" }],
      { conversationId: "conversation-1", turnKey: "crashed" },
      store,
      ctl
    );
    const [left = ""] = filesUnder(harness.root);
    const longAgo = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(left, longAgo, longAgo);
    await provider.onSessionEnd(context, state, { reason: "completed" });
    expect(filesUnder(harness.root)).toEqual([]);
  });

  it("succeeds with nothing there at all", async () => {
    await expect(
      lifecycle().onSessionEnd(contextFor("session-z"), null, {
        reason: "deleted",
      })
    ).resolves.toBeUndefined();
  });
});
