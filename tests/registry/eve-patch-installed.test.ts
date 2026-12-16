/**
 * Registry batch 7b, lane A (design 3.1 and 6; decision PRG230): eve's declarations are patched,
 * type only, so every place eve hands a model words takes the door's brand. The patch is held here
 * three ways, since `skipLibCheck` would hide a patch that never applied: the lockfile names it by
 * its hash, so a frozen install refuses a patch file that changed without a fresh lock; the image's
 * Dockerfile copies `patches/` before each of its two installs, so the image installs eve patched as
 * this machine does (Dockerfile:50 and :103 when the design was written); and the patch touches
 * `.d.ts` files alone, at exactly the declaration lines the design lists, beside one type import per
 * file and the brands themselves, so no line of eve's code that runs changes, and a new line a
 * later edit slips in is caught. Since the fix round's cold check (PRG265) a handle's sinks are
 * members no code can call (`EveSink`), each handle's file adding the one interface its sinks are
 * called by, which the door alone reaches (`Eve*Sinks`), and the channels' index exporting them.
 * `tests/registry/eve-sink-types.test.ts` and `eve-handle-views.test.ts` hold what the patch does.
 * Since decision BLD1 the patch also changes one line of eve's code that runs in each of two files
 * (`runtime` below), held to exactly the listed replacements of eve's published line, so nothing
 * else in those files can change, and no other file of code that runs can join them.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const patchPath = "patches/eve@1.0.0-rc.8.patch";
const read = (file: string) => readFileSync(join(root, file), "utf8");

/** Each declaration line the patch changes, by eve's file and the line's number in eve as published. */
const listed = {
  // A session's send and respond (16, 17) and a route's create, send and respond (45, 47, 49) are
  // sinks only the door calls since the fix round's cold check (PRG265).
  "dist/src/channel/session.d.ts": [16, 17, 49, 50, 61, 63, 71],
  "dist/src/channel/channel-operations.d.ts": [20, 21, 30, 45, 47, 49],
  "dist/src/channel/cross-channel-receive.d.ts": [16],
  "dist/src/shared/channel-definition.d.ts": [39],
  "dist/src/public/definitions/hook.d.ts": [137],
  // A workflow tool's message and schema (42, 75), and since the convergence cold check each kind of
  // definition `defineWorkflowTool` makes (165, 175, 188), a definer's brand (PRG285).
  "dist/src/tools/workflow-definition.d.ts": [42, 75, 165, 175, 188],
  // A tool's description (33), and since the convergence cold check what `defineTool` makes (295,
  // 305, 315, 325, 326) and the disabled tool's sentinel (348), a definer's brand (PRG285).
  "dist/src/tools/definition.d.ts": [33, 295, 305, 315, 325, 326, 348],
  // Every `defineDynamic`'s sentinel, and eve's own provided file tools (PRG285).
  "dist/src/dynamic/definition.d.ts": [116],
  "dist/src/tools/provided/glob.d.ts": [24],
  "dist/src/tools/provided/write-file.d.ts": [22],
  "dist/src/tools/provided/edit-file.d.ts": [18],
  "dist/src/shared/schedule-definition.d.ts": [10, 28],
  "dist/src/shared/instructions-definition.d.ts": [12],
  // What `defineInstructions` and `defineSkill` make, a definer's brand (PRG285).
  "dist/src/public/definitions/instructions.d.ts": [15],
  "dist/src/public/definitions/skill.d.ts": [22],
  "dist/src/shared/skill-definition.d.ts": [17, 19],
  "dist/src/shared/agent-definition.d.ts": [345],
  // An agent's description (35), and what `defineAgent` makes, a definer's brand (65, PRG285).
  "dist/src/public/definitions/agent.d.ts": [35, 65],
  "dist/src/public/definitions/remote-agent.d.ts": [20],
  "dist/src/protocol/session-events/families/response.d.ts": [6],
  // parseAnswer and parseAnswers keep an answer's words as plain text (design 3.1).
  "dist/src/shared/input.d.ts": [12],
  "dist/src/public/definitions/workspace-agent.d.ts": [14],
  // A memory's description, and since batch 7b's cold check each message it recalls (PRG256), and
  // what `defineMemory` makes, a definer's brand (101, PRG285).
  "dist/src/public/memory/index.d.ts": [31, 92, 101],
  "dist/src/public/definitions/connections/mcp.d.ts": [51],
  // eve's own approval judge, decision model and OpenAPI connection, none used today, so none
  // takes words written in code (the cold check on batch 7b, PRG260).
  "dist/src/tools/approval/policies.d.ts": [10, 13, 14],
  "dist/src/ai/decision-types.d.ts": [18, 30],
  "dist/src/public/definitions/connections/openapi.d.ts": [9, 52],
  "dist/src/shared/channel-delivery.d.ts": [9, 11, 16],
  // The brands, exported where a channel's types are.
  "dist/src/public/channels/index.d.ts": [5],
  // The brands themselves, added at the end and changing nothing above them.
  "dist/src/shared/message-content.d.ts": [],
} as const satisfies Readonly<Record<string, readonly number[]>>;

/**
 * The patch's code that runs (decision BLD1): `eve build`'s sandbox prewarm loads the app's authored
 * modules as ONE code-split graph, the one eve's own compiler already builds
 * (`createAuthoredModuleGraph`), instead of one rolldown bundle of the whole tree per module (236
 * of them, 584 of the build's 624 s on a laptop). Each file changes at one line of eve's minified
 * code, `line`, and the patched line is eve's published line with exactly these replacements, each
 * found once, in order.
 */
const runtime = {
  "dist/src/execution/sandbox/prewarm.js": {
    line: 2,
    replace: [
      [
        "loadCompiledModuleMapFromAuthoredSource({compiledArtifactsSource:e.compiledArtifactsSource})",
        "loadCompiledModuleMapFromAuthoredSource({compiledArtifactsSource:e.compiledArtifactsSource,sharedModuleGraph:!0})",
      ],
    ],
  },
  "dist/src/internal/authored-module-map-loader.js": {
    line: 1,
    replace: [
      [
        'import{renameWithTransientBusyRetry}from"#shared/rename-with-retry.js";',
        'import{renameWithTransientBusyRetry}from"#shared/rename-with-retry.js";import{createAuthoredModuleGraph}from"#internal/authored-module-graph.js";',
      ],
      [
        "e.compiledArtifactsSource.appRoot,e.authoredAppRoot)}",
        "e.compiledArtifactsSource.appRoot,e.authoredAppRoot,e.sharedModuleGraph===!0)}",
      ],
      [
        "async function hydrateCompiledModuleMapFromManifest(e,t,n=e.appRoot){",
        "async function hydrateCompiledModuleMapFromManifest(e,t,n=e.appRoot,g=!1){",
      ],
      [
        "for(let t of a)i[t.nodeId]={modules:await hydrateCompiledNodeScope(t.manifest,n,t=>resolve(n,relative(e.appRoot,t)))};return{nodes:i}}",
        "let p=t=>resolve(n,relative(e.appRoot,t));let s=g?createAuthoredModuleGraph(a.flatMap(t=>collectRuntimeModuleBindingsForManifest(t.manifest).flatMap(({binding:t})=>isSharedGraphBinding(t)?[p(t.backing.sourcePath)]:[])),{appRoot:n}):void 0;for(let t of a)i[t.nodeId]={modules:await hydrateCompiledNodeScope(t.manifest,n,p,s)};return{nodes:i}}function isSharedGraphBinding(e){return e.backing.kind!==`programmatic`&&e.owner.kind===`application`&&resolveExtensionBindingMountId(e)===void 0}",
      ],
      [
        "async function hydrateCompiledNodeScope(e,t,n){",
        "async function hydrateCompiledNodeScope(e,t,n,s){",
      ],
      [
        "externalDependencies:i.backing.externalDependencies,extension:",
        "externalDependencies:i.backing.externalDependencies,graph:s!==void 0&&isSharedGraphBinding(i)?s:void 0,extension:",
      ],
    ],
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly line: number;
      readonly replace: readonly (readonly [string, string])[];
    }
  >
>;

/**
 * What each file adds beyond its changed lines and its import (PRG265): the brands' own block (a
 * blank line, then three brands with their symbols and notes, two parts, the message, the history
 * entry and the sink), each handle's sinks interface (a note, the interface and its methods) and
 * the channels' index's export of those interfaces.
 */
const beyondLines = new Map([
  // With the definers' brand since the convergence cold check, its note and its class (PRG285).
  ["dist/src/shared/message-content.d.ts", 21],
  ["dist/src/channel/session.d.ts", 5],
  ["dist/src/channel/channel-operations.d.ts", 6],
  ["dist/src/channel/cross-channel-receive.d.ts", 4],
  ["dist/src/public/definitions/hook.d.ts", 4],
  ["dist/src/tools/workflow-definition.d.ts", 4],
  ["dist/src/public/channels/index.d.ts", 1],
]);

/** The files that import no brand: the brands' own, their re-export, and parseAnswer's plain text. */
const importFree: ReadonlySet<string> = new Set([
  "dist/src/shared/message-content.d.ts",
  "dist/src/public/channels/index.d.ts",
  "dist/src/shared/input.d.ts",
]);

interface FileDiff {
  readonly file: string;
  readonly removed: number[];
  readonly removedText: string[];
  readonly added: { readonly at: number; readonly text: string }[];
}

/** The patch, read as a unified diff: each file's removed lines by eve's numbers, and its added lines. */
function filesOf(patch: string) {
  const files: FileDiff[] = [];
  let current: FileDiff | undefined;
  let before = 0;
  let after = 0;
  for (const line of patch.split("\n")) {
    const header = /^diff --git a\/(\S+) b\/(\S+)$/u.exec(line);
    if (header) {
      current = {
        file: header[1] ?? "",
        removed: [],
        removedText: [],
        added: [],
      };
      files.push(current);
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      continue;
    }
    if (
      current === undefined ||
      line.startsWith("---") ||
      line.startsWith("+++")
    ) {
      continue;
    }
    if (line.startsWith("-")) {
      current.removed.push(before);
      current.removedText.push(line.slice(1));
      before += 1;
    } else if (line.startsWith("+")) {
      current.added.push({ at: after, text: line.slice(1) });
      after += 1;
    } else if (line.startsWith(" ")) {
      before += 1;
      after += 1;
    }
  }
  return files;
}

describe("eve's type-only patch", () => {
  it("makes each handle's sink a member nothing calls, its signature the door's alone (PRG265)", () => {
    const added = filesOf(read(patchPath)).flatMap((diff) =>
      diff.added.map(({ text }) => `${diff.file}: ${text.trim()}`)
    );
    for (const line of [
      'dist/src/channel/session.d.ts: readonly send: EveSink<"session.send">;',
      'dist/src/channel/session.d.ts: readonly respond: EveSink<"session.respond">;',
      'dist/src/channel/channel-operations.d.ts: readonly create: EveSink<"source.create">;',
      'dist/src/channel/channel-operations.d.ts: readonly send: EveSink<"source.send">;',
      'dist/src/channel/channel-operations.d.ts: readonly respond: EveSink<"source.respond">;',
      'dist/src/channel/cross-channel-receive.d.ts: readonly send: EveSink<"target.send">;',
      'dist/src/public/definitions/hook.d.ts: readonly continue: EveSink<"hook.continue">;',
      'dist/src/tools/workflow-definition.d.ts: readonly send: EveSink<"agent.send">;',
      "dist/src/channel/session.d.ts: export interface EveSessionSinks {",
      "dist/src/channel/channel-operations.d.ts: export interface EveSourceSinks<TState = undefined> {",
      "dist/src/channel/cross-channel-receive.d.ts: export interface EveTargetSinks {",
      "dist/src/public/definitions/hook.d.ts: export interface EveContinueSinks {",
      "dist/src/tools/workflow-definition.d.ts: export interface EveAgentSinks {",
    ]) {
      expect(added).toContain(line);
    }
    // And a file part's name and type are words the door makes, beside its data.
    expect(added).toContain(
      'dist/src/shared/message-content.d.ts: export interface EveModelFilePart { readonly type: "file"; readonly mediaType: EveModelWords; readonly filename?: EveModelWords; readonly data: EveModelFile; }'
    );
  });

  it("is named by the workspace and by the lockfile, by the hash of the file as it stands", () => {
    expect(read("pnpm-workspace.yaml")).toMatch(
      /^patchedDependencies:\n {2}eve@1\.0\.0-rc\.8: patches\/eve@1\.0\.0-rc\.8\.patch$/mu
    );
    const hash = createHash("sha256").update(read(patchPath)).digest("hex");
    const lock = read("pnpm-lock.yaml");
    expect(lock).toMatch(
      new RegExp(
        `^patchedDependencies:\\n {2}eve@1\\.0\\.0-rc\\.8: ${hash}$`,
        "mu"
      )
    );
    // Every place the lock resolves eve (its importer, its snapshot and each dependent's), it
    // resolves the patched copy.
    const resolved = lock.match(/1\.0\.0-rc\.8\([^)\n]*\)/gu) ?? [];
    expect(resolved.length).toBeGreaterThanOrEqual(3);
    expect(
      resolved.filter((entry) => entry !== `1.0.0-rc.8(patch_hash=${hash})`)
    ).toEqual([]);
  });

  it("is copied into the image before each install", () => {
    const stages = new Map<string, boolean>();
    let stage = "";
    let patched = false;
    const installs: { readonly line: number; readonly patched: boolean }[] = [];
    for (const [index, line] of read("Dockerfile").split("\n").entries()) {
      const from = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/iu.exec(line);
      if (from) {
        patched = stages.get(from[1] ?? "") ?? false;
        stage = from[2] ?? "";
        stages.set(stage, patched);
        continue;
      }
      if (/^COPY\s/iu.test(line) && !line.includes("--from=")) {
        const sources = new Set(
          line
            .replace(/^COPY\s+/iu, "")
            .split(/\s+/u)
            .filter((word) => word !== "" && !word.startsWith("--"))
            .slice(0, -1)
        );
        if (
          sources.has(".") ||
          sources.has("patches") ||
          sources.has("patches/")
        ) {
          patched = true;
          stages.set(stage, true);
        }
      }
      if (/^RUN\s+pnpm\s+(?:fetch|install)\b/iu.test(line)) {
        installs.push({ line: index + 1, patched });
      }
    }
    // The deps stage's fetch, the build stage's install, the check stage's fetch and its install.
    expect(installs).toHaveLength(4);
    expect(installs.filter((install) => !install.patched)).toEqual([]);
  });

  it("changes exactly the listed code that runs, one line in each of two files (BLD1)", () => {
    const code = filesOf(read(patchPath)).filter(
      (diff) => !diff.file.endsWith(".d.ts")
    );
    expect(code.map((diff) => diff.file).toSorted()).toEqual(
      Object.keys(runtime).toSorted()
    );
    const listedCode = new Map(Object.entries(runtime));
    for (const diff of code) {
      const listing = listedCode.get(diff.file);
      expect(listing).toBeDefined();
      const { line, replace } = listing ?? { line: 0, replace: [] };
      expect(diff.removed).toEqual([line]);
      expect(diff.added.map(({ at }) => at)).toEqual([line]);
      let expected = diff.removedText[0] ?? "";
      for (const [from, to] of replace) {
        expect(expected.split(from)).toHaveLength(2);
        expected = expected.replace(from, () => to);
      }
      expect(diff.added[0]?.text).toBe(expected);
    }
  });

  it("changes exactly the listed declaration lines, type only", () => {
    const changed = filesOf(read(patchPath))
      .filter((diff) => !Object.hasOwn(runtime, diff.file))
      .map((diff) => {
        const imports = diff.added.filter(({ text }) =>
          text.startsWith("import type {")
        );
        return {
          file: diff.file,
          typeOnly: diff.file.endsWith(".d.ts"),
          removed: [...diff.removed].toSorted((a, b) => a - b),
          // One type import of the brands, on the first line, where a file names one.
          imports: imports.map(({ at, text }) => ({
            at,
            brands:
              /^import type \{ [A-Za-z, ]+ \} from "#shared\/message-content\.js";$/u.test(
                text
              ),
          })),
          // What it adds beyond each removed line again and that import: in the brands' own file, the
          // brands, and nowhere else anything.
          beyond: diff.added.length - diff.removed.length - imports.length,
          brands: diff.added.some(({ text }) =>
            text.includes(
              'export interface EveModelWords { readonly [eveModelWords]: "eve-model-words"; }'
            )
          ),
        };
      });
    const brandsFile = "dist/src/shared/message-content.d.ts";
    expect(changed.toSorted((a, b) => a.file.localeCompare(b.file))).toEqual(
      Object.entries(listed)
        .map(([file, removed]) => ({
          file,
          typeOnly: true,
          removed: [...removed],
          imports: importFree.has(file) ? [] : [{ at: 1, brands: true }],
          beyond: beyondLines.get(file) ?? 0,
          brands: file === brandsFile,
        }))
        .toSorted((a, b) => a.file.localeCompare(b.file))
    );
  });
});
