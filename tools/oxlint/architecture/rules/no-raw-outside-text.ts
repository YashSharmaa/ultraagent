import path from "node:path";

import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { isTestFile, repositoryRelativePath } from "../layers.ts";
import {
  canaryPipelines,
  mintsScreened,
  notYetThrough,
  oursOnly,
  ownsUntrusted,
  ownsUntrustedFolders,
  pageWordReaders,
  toolDefiners,
  toolRelays,
} from "../outside-policy.ts";

/** The layers that ship: an eval or a script reads its own fixtures, never a person's. */
const shipping: ReadonlySet<string> = new Set([
  "agent",
  "app",
  "compose",
  "config",
  "core",
  "db",
  "shared",
  "web",
]);

/** The names the browser worker gives a page it read. */
const snapshotNames: ReadonlySet<string> = new Set([
  "after",
  "before",
  "later",
  "outlined",
  "page",
  "reading",
  "snapshot",
]);
/** A snapshot's fields that hold the page's own words. */
const pageWordFields: ReadonlySet<string> = new Set([
  "dialogs",
  "dismissed",
  "lines",
  "text",
  "title",
]);
const untrustedNames: ReadonlySet<string> = new Set([
  "asUntrustedData",
  "untrustedFields",
]);
const untrustedModule = /(?:^@core|\/core|^\.\.?)?\/safety\/untrusted$/u;
const outsideModule = /(?:^@core|\/core|^\.\.?)?\/content-screen\/outside$/u;
const browserWorker = `agent${path.sep}subagents${path.sep}browser-agent${path.sep}`;

function listed(relative: string, list: readonly string[]) {
  return list.includes(relative.split(path.sep).join("/"));
}

function inFolder(relative: string, folders: readonly string[]) {
  const posix = relative.split(path.sep).join("/");
  return folders.some((folder) => posix.startsWith(folder));
}

/** The repository module an import names, without its extension, or nothing for a package. */
function moduleOf(relative: string, source: string) {
  const from = relative.split(path.sep).join("/");
  let target: string;
  if (source.startsWith("@agent/"))
    target = `agent/${source.slice("@agent/".length)}`;
  else if (source.startsWith("./") || source.startsWith("../"))
    target = path.posix.join(path.posix.dirname(from), source);
  else return undefined;
  return target.replace(/\.(?:[cm]?[jt]sx?)$/u, "");
}

/** The relay an import names, if it is one (`toolRelays`). */
function relayOf(relative: string, source: string) {
  const target = moduleOf(relative, source);
  if (target === undefined) return undefined;
  return toolRelays.find((relay) => relay.module === target);
}

/** `x.llm.complete(...)`, `x.llm.decide(...)`, or `llm.complete(...)`. */
function asksAModel(node: ESTree.CallExpression) {
  const callee = node.callee;
  if (callee.type !== "MemberExpression" || callee.computed) return false;
  if (callee.property.type !== "Identifier") return false;
  if (callee.property.name !== "complete" && callee.property.name !== "decide")
    return false;
  const owner = callee.object;
  if (owner.type === "Identifier") return owner.name === "llm";
  return (
    owner.type === "MemberExpression" &&
    !owner.computed &&
    owner.property.type === "Identifier" &&
    owner.property.name === "llm"
  );
}

function importedName(
  specifier: ESTree.ImportDeclaration["specifiers"][number]
) {
  if (specifier.type !== "ImportSpecifier") return undefined;
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;
}

/**
 * The one boundary for outside text (decision SCV1, design 3.4): what an import or a type cannot
 * hold. Only the screen mints a `Screened` value; outside words are made ready for a model only by
 * the safety layer and the screen; a module that asks a model is probed by the canary suite or
 * says it carries our words only; the browser worker reads a page's words only through its one
 * screened read; and `defineTool` comes from the one wrapper door 1 goes through. What is not yet
 * through the boundary is listed in `outside-policy.ts`, file by file, and those lists only shrink.
 */
export const noRawOutsideTextRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep outside text on its one boundary: screened, or our own words.",
    },
    messages: {
      mint: "Only the screen mints a Screened value: take one from agent/lib/messaging/screen.ts.",
      untrusted:
        "{{name}} hands a model a plain string. Return the field to the screen (screenedRead, screenedJson) and hand on what it gives.",
      pipeline:
        "This asks a model: put the module on the canary's probes (canaryPipelines) or, if it carries only our own words, on oursOnly, in tools/oxlint/architecture/outside-policy.ts.",
      pageWords:
        "A page's {{field}} is read only through its one view (viewOf, lib/reading.ts). Take it from the PageView.",
      defineTool:
        "A tool is defined through agent/lib/tools/define.ts, door 1's wrapper (registeredTool, its words from its seed), not with eve/tools' defineTool.",
      relay:
        "{{name}} defines a tool on the framework, outside door 1's wrapper (agent/lib/tools/define.ts): only a file listed in rawDefineTool may use it until door 1 lands.",
    },
    schema: [],
  },
  createOnce(context) {
    let relative = "";
    let production = false;
    let inAgent = false;
    let inBrowser = false;
    let mayMint = false;
    let mayUntrusted = false;
    let mayAsk = false;
    let mayReadPage = false;
    let mayDefine = false;
    let relayOnFramework = false;

    return {
      before() {
        relative =
          repositoryRelativePath(context.filename, path.resolve(context.cwd)) ??
          "";
        const [root] = relative.split(path.sep);
        production =
          relative !== "" &&
          !isTestFile(relative) &&
          root !== undefined &&
          shipping.has(root);
        inAgent = relative.startsWith(`agent${path.sep}`);
        inBrowser = relative.startsWith(browserWorker);
        mayMint =
          listed(relative, mintsScreened) ||
          inFolder(relative, ["core/content-screen/"]);
        mayUntrusted =
          listed(relative, ownsUntrusted) ||
          inFolder(relative, ownsUntrustedFolders) ||
          listed(relative, notYetThrough.rawUntrusted);
        mayAsk =
          listed(relative, canaryPipelines) ||
          listed(relative, oursOnly) ||
          listed(relative, notYetThrough.unscreenedPipelines);
        mayReadPage =
          listed(relative, pageWordReaders) ||
          listed(relative, notYetThrough.rawPageWords);
        mayDefine =
          listed(relative, toolDefiners) ||
          listed(relative, notYetThrough.rawDefineTool);
        const self = relative.split(path.sep).join("/").replace(/\.ts$/u, "");
        relayOnFramework = toolRelays.some(
          (relay) => relay.onFramework && relay.module === self
        );
      },
      ImportDeclaration(node) {
        if (!production) return;
        const source = node.source.value;
        const relay = inAgent ? relayOf(relative, source) : undefined;
        const mayRelay =
          mayDefine ||
          (relay !== undefined && inFolder(relative, relay.usedFrom));
        for (const specifier of node.specifiers) {
          // A namespace or default import of a relay takes every name it defines a tool with.
          if (
            relay !== undefined &&
            !mayRelay &&
            specifier.type !== "ImportSpecifier"
          ) {
            context.report({
              node: specifier,
              messageId: "relay",
              data: { name: relay.names.join(", ") },
            });
            continue;
          }
          const name = importedName(specifier);
          if (name === undefined) continue;
          if (relay !== undefined && !mayRelay && relay.names.includes(name)) {
            context.report({
              node: specifier,
              messageId: "relay",
              data: { name },
            });
          }
          if (
            name === "mintScreened" &&
            outsideModule.test(source) &&
            !mayMint
          ) {
            context.report({ node: specifier, messageId: "mint" });
          }
          if (
            untrustedNames.has(name) &&
            untrustedModule.test(source) &&
            !mayUntrusted
          ) {
            context.report({
              node: specifier,
              messageId: "untrusted",
              data: { name },
            });
          }
          if (
            name === "defineTool" &&
            source === "eve/tools" &&
            inAgent &&
            !mayDefine &&
            !relayOnFramework
          ) {
            context.report({ node: specifier, messageId: "defineTool" });
          }
        }
      },
      // Handing a relay's names on is using them.
      ExportNamedDeclaration(node) {
        if (!production || !inAgent || node.source === null) return;
        const relay = relayOf(relative, node.source.value);
        if (relay === undefined || mayDefine) return;
        for (const specifier of node.specifiers) {
          const local =
            specifier.local.type === "Identifier"
              ? specifier.local.name
              : specifier.local.value;
          if (!relay.names.includes(local)) continue;
          context.report({
            node: specifier,
            messageId: "relay",
            data: { name: local },
          });
        }
      },
      ExportAllDeclaration(node) {
        if (!production || !inAgent) return;
        const relay = relayOf(relative, node.source.value);
        if (relay === undefined || mayDefine) return;
        context.report({
          node,
          messageId: "relay",
          data: { name: relay.names.join(", ") },
        });
      },
      CallExpression(node) {
        if (production && inAgent && !mayAsk && asksAModel(node)) {
          context.report({ node, messageId: "pipeline" });
        }
      },
      MemberExpression(node) {
        if (!production || !inBrowser || mayReadPage || node.computed) return;
        if (node.object.type !== "Identifier") return;
        if (!snapshotNames.has(node.object.name)) return;
        if (node.property.type !== "Identifier") return;
        if (!pageWordFields.has(node.property.name)) return;
        context.report({
          node,
          messageId: "pageWords",
          data: { field: node.property.name },
        });
      },
    };
  },
});
