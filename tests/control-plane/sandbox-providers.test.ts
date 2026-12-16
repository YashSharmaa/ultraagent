/**
 * Every agent of ours names a sandbox provider written here, or shares its parent's, and only the
 * code agent ever holds a machine. A subagent with no sandbox file gets the framework's default,
 * and a production build made where no Docker runs records no provider for it at all: that is how
 * the browser worker's screenshots reached its model as a note (decision HX25). So this walks the
 * folders rather than a list somebody keeps, and the next subagent is held to it without being
 * named here. Model-written code runs in one place, the code agent's machine (AD9, BW3): the
 * coordinator, the browser worker and every other worker keep the blob store's provider, whose
 * `spawn` refuses, and a child shares a machine only beneath the code agent (SR16).
 *
 * When a build of this very source is on disk, its own record is read too: each node's provider in
 * `.output/.eve/compile/compiled-agent-manifest.json` must be the one read here, and every node with
 * a provider of its own must have its prepared artifact in `sandbox-prepared-artifacts.json`.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SandboxEnvironment, SandboxSelector } from "eve/sandbox";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const selectorMark = Symbol.for("eve.sandbox-selector");
const parentMark = Symbol.for("eve.sandbox-parent-definition");
const environmentMark = Symbol.for("eve.sandbox-environment");
const runtimeMark = Symbol.for("eve.sandbox-provider-runtime");

/** The blob store's provider: attachments only, and a `spawn` that refuses (`agent/lib/media/blob-sandbox.ts`). */
const attachmentsOnly = "blob-attachments";
const codeAgent = "agent/subagents/code-agent";

interface AgentNode {
  /**
   * The framework's own id for it: `__root__`, `subagents/<name>`, and below a subagent its parent's
   * id, `::` and `subagents/<name>` (`subagents/code-agent::subagents/item-agent`).
   */
  readonly nodeId: string;
  readonly folder: string;
  readonly parent: AgentNode | undefined;
}

/** The root and every subagent declared beneath it, at any depth. */
function agentNodes(folder = "agent", parent?: AgentNode): AgentNode[] {
  const node: AgentNode = {
    nodeId:
      parent === undefined
        ? "__root__"
        : parent.parent === undefined
          ? folder.slice("agent/".length)
          : `${parent.nodeId}::${folder.slice(parent.folder.length + 1)}`,
    folder,
    parent,
  };
  const below = join(folder, "subagents");
  const children = existsSync(below)
    ? readdirSync(below, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() &&
            existsSync(join(below, entry.name, "agent.ts"))
        )
        .flatMap((entry) => agentNodes(join(below, entry.name), node))
    : [];
  return [node, ...children];
}

/** Our own agent code, tests left out, as one text to look a provider's name up in. */
const agentSource = readdirSync("agent", { recursive: true, encoding: "utf8" })
  .filter(
    (path) =>
      path.endsWith(".ts") &&
      !path.endsWith(".test.ts") &&
      !path.split("/").includes("tests")
  )
  .map((path) => readFileSync(join("agent", path), "utf8"))
  .join("\n");

/** The providers the framework ships under its own names, read from its own source. */
const framework = new Set(
  [
    ...readdirSync("node_modules/eve/dist/src", {
      recursive: true,
      encoding: "utf8",
    }),
  ]
    .filter((path) => path.endsWith(".js") && path.includes("sandbox"))
    .flatMap((path) =>
      [
        ...readFileSync(
          join("node_modules/eve/dist/src", path),
          "utf8"
        ).matchAll(/(?:PROVIDER_NAME=|\bname:)`([a-z0-9-]+)`/gu),
      ].map(([, name]) => name ?? "")
    )
);

/** A provider written here: defined by our own code, under a name the framework does not ship. */
const writtenHere = (provider: string) =>
  !framework.has(provider) &&
  agentSource.includes("defineSandboxProvider") &&
  agentSource.includes(`"${provider}"`);

const implementationSchema = z.looseObject({
  implementation: z.looseObject({
    prepare: z.instanceof(Function),
    start: z.instanceof(Function),
    resume: z.instanceof(Function),
    onSessionEnd: z.instanceof(Function),
  }),
  providerName: z.string(),
});

/** The selector a sandbox file default-exports, kept as the very function the framework gets. */
const selectorSchema = z.custom<SandboxSelector>(
  (value) => value instanceof Function
);
/** An environment a sandbox file exports: the framework's mark on the object itself. */
const environmentSchema = z.custom<SandboxEnvironment>(
  (value) =>
    value instanceof Object &&
    Object.getOwnPropertyDescriptor(value, environmentMark)?.value === true
);
const sandboxModule = z.looseObject({
  default: selectorSchema,
  environment: z.unknown().optional(),
});

/**
 * Whether the framework put this mark on a definition: an own property under a registered
 * symbol, read the way its compiler reads it (`eve/dist/src/compiler/normalize-sandbox.js`).
 */
function carries(value: SandboxSelector | SandboxEnvironment, mark: symbol) {
  return Object.getOwnPropertyDescriptor(value, mark)?.value === true;
}

/** What a sandbox file gives the framework, read the way its compiler reads it. */
async function sandboxOf(node: AgentNode) {
  const file = join(node.folder, "sandbox.ts");
  if (!existsSync(file)) return { kind: "missing" as const, file };
  const loaded = sandboxModule.parse(
    await import(/* @vite-ignore */ join(process.cwd(), file))
  );
  if (!carries(loaded.default, selectorMark)) {
    return { kind: "no-selector" as const, file };
  }
  if (carries(loaded.default, parentMark)) {
    return { kind: "parent" as const, file };
  }
  const environment = environmentSchema.safeParse(loaded.environment);
  if (!environment.success) return { kind: "no-environment" as const, file };
  const runtime = implementationSchema.safeParse(
    Object.getOwnPropertyDescriptor(environment.data, runtimeMark)?.value
  );
  return runtime.success
    ? { kind: "own" as const, file, provider: runtime.data.providerName }
    : { kind: "no-lifecycle" as const, file };
}

const nodes = agentNodes();
const read = new Map(
  await Promise.all(
    nodes.map(async (node) => [node.nodeId, await sandboxOf(node)] as const)
  )
);

/** The provider a node ends up on: its own, or the nearest ancestor's it shares. */
function effectiveProvider(node: AgentNode): string | undefined {
  const own = read.get(node.nodeId);
  if (own?.kind === "own") return own.provider;
  if (own?.kind === "parent" && node.parent)
    return effectiveProvider(node.parent);
  return undefined;
}

const underCodeAgent = (node: AgentNode): boolean =>
  node.parent !== undefined &&
  (node.parent.folder === codeAgent || underCodeAgent(node.parent));

describe("every agent's sandbox", () => {
  it("is found for the root and each subagent, by walking the folders", () => {
    expect(nodes.map(({ folder }) => folder)).toEqual(
      expect.arrayContaining(["agent", "agent/subagents/browser-agent"])
    );
    // The blob store's provider is written here and the framework's own are found, or none of this says anything.
    expect(writtenHere(attachmentsOnly)).toBe(true);
    expect([...framework]).toEqual(
      expect.arrayContaining(["docker", "default"])
    );
  });

  it("is a file of its own, so no agent falls to the framework's default", () => {
    const missing = [...read.values()]
      .filter((sandbox) => sandbox.kind === "missing")
      .map(({ file }) => file);
    expect(missing).toEqual([]);
  });

  it("is a selector the framework accepts, which shares its parent's or opens an environment it exports", () => {
    const refused = [...read.values()]
      .filter(
        (sandbox) =>
          sandbox.kind !== "own" &&
          sandbox.kind !== "parent" &&
          sandbox.kind !== "missing"
      )
      .map(({ file, kind }) => `${file}: ${kind}`);
    expect(refused).toEqual([]);
  });

  it("names a provider written here, never one the framework ships", () => {
    const foreign = nodes.flatMap((node) => {
      const own = read.get(node.nodeId);
      return own?.kind === "own" && !writtenHere(own.provider)
        ? [`${own.file}: ${own.provider}`]
        : [];
    });
    expect(foreign).toEqual([]);
  });

  it("shares a parent's only where there is a parent with a provider of its own above it", () => {
    const orphaned = nodes
      .filter((node) => read.get(node.nodeId)?.kind === "parent")
      .filter((node) => effectiveProvider(node) === undefined)
      .map(({ folder }) => folder);
    expect(orphaned).toEqual([]);
    expect(read.get("__root__")?.kind).toBe("own");
  });

  it("holds no machine anywhere but the code agent and the children that share its machine (HX1, AD9)", () => {
    const machines = nodes
      .filter((node) => effectiveProvider(node) !== attachmentsOnly)
      .map(({ folder }) => folder);
    const allowed = new Set(
      nodes
        .filter((node) => node.folder === codeAgent || underCodeAgent(node))
        .map(({ folder }) => folder)
    );
    expect(machines.filter((folder) => !allowed.has(folder))).toEqual([]);
    // The coordinator and the browser worker run no script a model wrote (BW3).
    expect(
      effectiveProvider(
        nodes[0] ?? { nodeId: "", folder: "", parent: undefined }
      )
    ).toBe(attachmentsOnly);
    expect(
      nodes
        .filter((node) => node.folder.endsWith("/browser-agent"))
        .map((node) => effectiveProvider(node))
    ).toEqual([attachmentsOnly]);
  });

  const code = nodes.find((node) => node.folder === codeAgent);
  const opened = new Set(
    [...read.values()].flatMap((sandbox) =>
      sandbox.kind === "own" ? [sandbox.provider] : []
    )
  );

  it.runIf(code === undefined)(
    "opens nothing but the blob store while no code agent is declared",
    () => {
      expect([...opened]).toEqual([attachmentsOnly]);
    }
  );

  it.skipIf(code === undefined)(
    "gives the code agent a machine of its own, which no other sandbox file opens",
    () => {
      const own = read.get(code?.nodeId ?? "");
      const machine = own?.kind === "own" ? own.provider : attachmentsOnly;
      expect(machine).not.toBe(attachmentsOnly);
      const opening = nodes.filter((node) => {
        const sandbox = read.get(node.nodeId);
        return sandbox?.kind === "own" && sandbox.provider === machine;
      });
      expect(opening.map(({ folder }) => folder)).toEqual([codeAgent]);
    }
  );
});

const manifestPath = ".output/.eve/compile/compiled-agent-manifest.json";
const preparedPath = ".output/.eve/compile/sandbox-prepared-artifacts.json";

const sandboxRecord = z.looseObject({
  providerName: z.string().nullable().optional(),
  inheritsParent: z.boolean().optional(),
  revisionHash: z.string(),
});
const manifestSchema = z.looseObject({
  sandbox: sandboxRecord.optional(),
  subagents: z
    .array(
      z.looseObject({
        nodeId: z.string(),
        agent: z.looseObject({ sandbox: sandboxRecord.optional() }),
      })
    )
    .catch([]),
});
const preparedSchema = z.looseObject({
  entries: z.array(
    z.looseObject({ nodeId: z.string(), providerName: z.string().nullable() })
  ),
});

/** The build's record of each node's sandbox, when the build on disk was made from this source. */
function freshRecord() {
  if (!existsSync(manifestPath) || !existsSync(preparedPath)) return undefined;
  const manifest = manifestSchema.parse(
    JSON.parse(readFileSync(manifestPath, "utf8"))
  );
  const records = new Map([
    ["__root__", manifest.sandbox],
    ...manifest.subagents.map(
      (subagent) => [subagent.nodeId, subagent.agent.sandbox] as const
    ),
  ]);
  // The framework's own revision hash of each sandbox file: equal only for the same bytes.
  const fresh = nodes.every((node) => {
    const file = join(node.folder, "sandbox.ts");
    const record = records.get(node.nodeId);
    if (!existsSync(file) || record === undefined) return false;
    const hash = createHash("sha256")
      .update("sandbox-source\0")
      .update(readFileSync(file))
      .digest("hex");
    return hash === record.revisionHash;
  });
  if (!fresh || records.size !== nodes.length) return undefined;
  const prepared = preparedSchema.parse(
    JSON.parse(readFileSync(preparedPath, "utf8"))
  );
  return { records, prepared: prepared.entries };
}

const record = freshRecord();

describe.skipIf(record === undefined)(
  "the build's own record of each sandbox, for a build of this source",
  () => {
    it("names the provider read from the source for every node, or that it shares its parent's", () => {
      const disagree = nodes.flatMap((node) => {
        const sandbox = read.get(node.nodeId);
        const built = record?.records.get(node.nodeId);
        const expected =
          sandbox?.kind === "own"
            ? { providerName: sandbox.provider }
            : { inheritsParent: true };
        return built !== undefined &&
          built.inheritsParent === expected.inheritsParent &&
          (built.providerName ?? undefined) === expected.providerName
          ? []
          : [node.nodeId];
      });
      expect(disagree).toEqual([]);
    });

    it("has a prepared artifact for each node with a provider of its own, and none with no provider", () => {
      const own = nodes.flatMap((node) => {
        const sandbox = read.get(node.nodeId);
        return sandbox?.kind === "own"
          ? [`${node.nodeId} ${sandbox.provider}`]
          : [];
      });
      const prepared = (record?.prepared ?? []).map(
        (entry) => `${entry.nodeId} ${entry.providerName ?? "none"}`
      );
      expect(prepared.toSorted()).toEqual(own.toSorted());
    });
  }
);
