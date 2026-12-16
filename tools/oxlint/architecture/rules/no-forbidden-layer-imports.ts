import path from "node:path";

import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import {
  canonicalPath,
  isTestFile,
  layerForPath,
  repositoryRelativePath,
  resolveRepositoryImport,
} from "../layers.ts";
import type { RepositoryLayer } from "../layers.ts";
import {
  agentMayNameVendor,
  isAgentForbiddenPackage,
  isComposeAllowedPackage,
  isCoreAllowedPackage,
  isTestOnlyPackage,
  isVendorPackage,
} from "../vendor-policy.ts";

const moduleMockMethods = new Set([
  "doMock",
  "doUnmock",
  "importActual",
  "importMock",
  "mock",
  "requireActual",
  "requireMock",
  "unmock",
  "unstable_mockModule",
]);

/**
 * Who may not import whom. Core, config and adapters are absent because they
 * work the other way round: an explicit list of what they may import.
 */
const forbiddenDependencies: Partial<
  Record<RepositoryLayer, ReadonlySet<RepositoryLayer>>
> = {
  // No layer that ships imports `evals/`, `scripts/` or `tools/` (decisions PRG95 and PRG98): they
  // may make registered text from words of their own, which the mint lint does not read there, so
  // code that ships reaching one could hand a model words no seed holds. Core, config and adapters,
  // which work from an allow list, never could.
  agent: new Set<RepositoryLayer>([
    "adapters",
    "app",
    "evals",
    "scripts",
    "tools",
    "web",
  ]),
  app: new Set<RepositoryLayer>([
    "adapters",
    "agent",
    "compose",
    "evals",
    "scripts",
    "tools",
  ]),
  compose: new Set<RepositoryLayer>([
    "agent",
    "app",
    "evals",
    "scripts",
    "tools",
    "web",
  ]),
  db: new Set<RepositoryLayer>([
    "adapters",
    "agent",
    "app",
    "compose",
    "config",
    "evals",
    "scripts",
    "tools",
    "web",
  ]),
  evals: new Set<RepositoryLayer>(["adapters"]),
  scripts: new Set<RepositoryLayer>(["adapters"]),
  shared: new Set<RepositoryLayer>([
    "adapters",
    "agent",
    "app",
    "compose",
    "config",
    "db",
    "evals",
    "scripts",
    "tools",
    "web",
  ]),
  tools: new Set<RepositoryLayer>(["adapters"]),
  web: new Set<RepositoryLayer>([
    "adapters",
    "agent",
    "app",
    "compose",
    "evals",
    "scripts",
    "tools",
  ]),
};

/** The layers that ship. A dev tool may reach for more, and a server must not. */
const productionLayers: ReadonlySet<RepositoryLayer> = new Set([
  "adapters",
  "agent",
  "app",
  "compose",
  "config",
  "core",
  "db",
  "shared",
  "web",
]);

/** The composition root's public face. The registry and the gates stay inside it. */
const agentVisibleCompose = /^compose\/(?:door|production|stack)(?:\.ts)?$/u;

/** A generated file or a checked-in type: nothing with behaviour to launder. */
function isAllowedUnownedPath(target: string) {
  const portable = target.split(path.sep).join("/");
  return (
    portable === "package.json" ||
    portable === "next-env.d.ts" ||
    portable.startsWith(".next/types/") ||
    portable.startsWith("types/")
  );
}

/** Files an adapter may import from core: the port contracts and policy types. */
function isAdapterVisibleCoreFile(relativePath: string) {
  const portable = relativePath.split(path.sep).join("/");
  return (
    portable.startsWith("core/ports/") ||
    /^core\/control-plane\/types(?:\.ts)?$/u.test(portable)
  );
}

/** `adapters/<port>/<vendor>` for a file inside a vendor folder. */
function adapterFolder(relativePath: string) {
  const [root, port, vendor, ...rest] = relativePath.split(path.sep);
  if (root !== "adapters" || !port || !vendor || rest.length === 0) {
    return undefined;
  }
  return `${root}/${port}/${vendor}`;
}

function moduleMockSource(
  node: ESTree.CallExpression
): ESTree.Node | undefined {
  const callee = node.callee;
  if (
    !("object" in callee) ||
    !("property" in callee) ||
    !("computed" in callee) ||
    callee.object.type !== "Identifier" ||
    (callee.object.name !== "vi" && callee.object.name !== "jest")
  ) {
    return undefined;
  }

  const method = callee.computed
    ? isStringLiteral(callee.property)
      ? callee.property.value
      : undefined
    : callee.property.type === "Identifier"
      ? callee.property.name
      : undefined;
  if (!method || !moduleMockMethods.has(method)) return undefined;

  const [source] = node.arguments;
  return source && isStringLiteral(source) ? source : undefined;
}

/** A template literal with no substitutions is as static as a string literal. */
function staticSpecifier(node: ESTree.Node) {
  if (isStringLiteral(node)) return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

export const noForbiddenLayerImportsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce the layer law: core is pure, only compose imports adapters, adapters see only port contracts, and vendor SDKs stay inside their adapter.",
    },
    messages: {
      forbiddenImport:
        "{{owner}} cannot import {{dependency}} under the repository dependency direction.",
      vendorImport:
        "{{owner}} cannot import the vendor package {{dependency}}. Only adapters/<port>/<vendor>/ may name a vendor SDK.",
      coreExternalImport:
        "core may import only core, zod and allow-listed pure utilities, not {{dependency}}.",
      configImport:
        "config may import only core/control-plane, not {{dependency}}.",
      adapterCoreImport:
        "An adapter may import only core/ports/* and core/control-plane/types from core, not {{dependency}}.",
      crossAdapterImport:
        "{{owner}} cannot import another adapter ({{dependency}}). Share behaviour through a port instead.",
      adapterOutsideVendorFolder:
        "Adapter code must live in adapters/<port>/<vendor>/, not {{dependency}}.",
      unanalyzableImport:
        "{{owner}} cannot use a computed import specifier: the layer law could not check it.",
      unownedImport:
        "{{owner}} cannot import {{dependency}}. No layer owns that path, so the layer law cannot speak for what it holds.",
      testPathImport:
        "Production code in {{owner}} cannot import the test path {{dependency}}. Test files are exempt from production rules, so this would launder what they hold.",
      composeInternalImport:
        "agent may import only compose/stack, compose/door and compose/production, not {{dependency}}.",
    },
    schema: [],
  },
  createOnce(context) {
    let repositoryRoot = "";
    let importer = "";
    let owner: RepositoryLayer | undefined;
    let testFile = false;
    let importerFolder: string | undefined;

    const report = (
      node: ESTree.Node,
      messageId:
        | "adapterCoreImport"
        | "configImport"
        | "coreExternalImport"
        | "crossAdapterImport"
        | "forbiddenImport"
        | "unanalyzableImport"
        | "unownedImport"
        | "testPathImport"
        | "composeInternalImport"
        | "vendorImport",
      dependency: string
    ) => {
      context.report({
        node,
        messageId,
        data: { owner: owner ?? "", dependency },
      });
    };

    const checkPackage = (node: ESTree.Node, source: string) => {
      if (owner === "core") {
        if (testFile && isTestOnlyPackage(source)) return;
        if (isVendorPackage(source)) {
          report(node, "vendorImport", source);
        } else if (!isCoreAllowedPackage(source)) {
          report(node, "coreExternalImport", source);
        }
        return;
      }
      if (owner === "config") {
        if (testFile && isTestOnlyPackage(source)) return;
        report(node, "configImport", source);
        return;
      }
      if (owner === "compose" && !isComposeAllowedPackage(source)) {
        if (testFile && isTestOnlyPackage(source)) return;
        report(node, "vendorImport", source);
        return;
      }
      if (
        owner === "agent" &&
        !testFile &&
        isAgentForbiddenPackage(source) &&
        !agentMayNameVendor(
          repositoryRelativePath(importer, repositoryRoot) ?? importer
        )
      ) {
        report(node, "vendorImport", source);
        return;
      }
      if (owner === "adapters" && /^(?:node:)?process$/u.test(source)) {
        report(node, "forbiddenImport", source);
      }
    };

    const checkLayer = (
      node: ESTree.Node,
      dependency: RepositoryLayer,
      target: string
    ) => {
      if (owner === "core") {
        if (dependency === "core" || (testFile && dependency === "tests")) {
          return;
        }
        report(node, "forbiddenImport", dependency);
        return;
      }
      if (owner === "agent" && dependency === "tests" && !testFile) {
        report(node, "testPathImport", target);
        return;
      }
      if (owner === "config") {
        const allowed =
          dependency === "config" ||
          target.split(path.sep).join("/").startsWith("core/control-plane/") ||
          (testFile && dependency === "tests");
        if (!allowed) report(node, "configImport", target);
        return;
      }
      if (owner === "adapters") {
        checkAdapterDependency(node, dependency, target);
        return;
      }
      if (owner && forbiddenDependencies[owner]?.has(dependency)) {
        report(node, "forbiddenImport", dependency);
      }
    };

    const checkAdapterDependency = (
      node: ESTree.Node,
      dependency: RepositoryLayer,
      target: string
    ) => {
      if (dependency === "adapters") {
        if (importerFolder && adapterFolder(target) === importerFolder) return;
        report(node, "crossAdapterImport", target);
        return;
      }
      if (testFile && (dependency === "core" || dependency === "tests")) return;
      if (dependency === "core") {
        if (!isAdapterVisibleCoreFile(target)) {
          report(node, "adapterCoreImport", target);
        }
        return;
      }
      report(node, "forbiddenImport", dependency);
    };

    const checkImport = (node: ESTree.Node, source: string) => {
      if (!owner) return;
      const inProduction = productionLayers.has(owner) && !testFile;
      // `zod/../@onkernel/sdk` is a path pretending to be an allowed package.
      if (inProduction && /(?:^|\/)\.\.(?:\/|$)/u.test(source)) {
        if (!source.startsWith(".") && !source.startsWith("@")) {
          report(node, "unanalyzableImport", "");
          return;
        }
      }
      const given = resolveRepositoryImport(importer, source, repositoryRoot);
      if (given === undefined) {
        checkPackage(node, source);
        return;
      }
      // A symlink can lead somewhere its spelling does not say.
      const resolved = canonicalPath(given);
      const realRoot = canonicalPath(repositoryRoot);
      const dependency = layerForPath(resolved, realRoot);
      const target = repositoryRelativePath(resolved, realRoot) ?? resolved;
      // An import usually leaves off the extension that makes a test file a test file.
      if (inProduction && (isTestFile(target) || target.endsWith(".test"))) {
        report(node, "testPathImport", target);
        return;
      }
      if (!dependency) {
        if (inProduction && !isAllowedUnownedPath(target)) {
          report(node, "unownedImport", target);
        }
        return;
      }
      if (
        owner === "agent" &&
        !testFile &&
        dependency === "compose" &&
        !agentVisibleCompose.test(target.split(path.sep).join("/"))
      ) {
        report(node, "composeInternalImport", target);
        return;
      }
      checkLayer(node, dependency, target);
    };

    const referencePattern =
      /^\/\/\/\s*<reference\s+(?:types|path)\s*=\s*["']([^"']+)["']/gmu;

    return {
      before() {
        repositoryRoot = path.resolve(context.cwd);
        importer = path.resolve(context.filename);
        owner = layerForPath(importer, repositoryRoot);
        const relativePath = repositoryRelativePath(importer, repositoryRoot);
        testFile = relativePath !== undefined && isTestFile(relativePath);
        importerFolder =
          relativePath === undefined ? undefined : adapterFolder(relativePath);
      },
      Program(node) {
        // A triple-slash reference pulls in types with no import statement to check.
        if (owner && !testFile) {
          for (const [, source] of context.sourceCode.text.matchAll(
            referencePattern
          )) {
            if (source) checkImport(node, source);
          }
        }
        if (owner === "adapters" && !importerFolder) {
          context.report({
            node,
            messageId: "adapterOutsideVendorFolder",
            data: {
              dependency:
                repositoryRelativePath(importer, repositoryRoot) ?? importer,
            },
          });
        }
      },
      ExportAllDeclaration(node) {
        checkImport(node.source, node.source.value);
      },
      ExportNamedDeclaration(node) {
        if (node.source) checkImport(node.source, node.source.value);
      },
      ImportDeclaration(node) {
        checkImport(node.source, node.source.value);
      },
      ImportExpression(node) {
        const source = staticSpecifier(node.source);
        if (source !== undefined) {
          checkImport(node.source, source);
        } else if (owner && productionLayers.has(owner)) {
          report(node.source, "unanalyzableImport", "");
        }
      },
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference.type === "TSExternalModuleReference") {
          checkImport(
            node.moduleReference.expression,
            node.moduleReference.expression.value
          );
        }
      },
      TSImportType(node) {
        const source = node.source;
        checkImport(source, source.value);
      },
      CallExpression(node) {
        const source = moduleMockSource(node);
        if (source && isStringLiteral(source)) {
          checkImport(source, source.value);
        }
      },
    };
  },
});
