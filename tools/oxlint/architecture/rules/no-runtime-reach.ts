import path from "node:path";

import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import { isTestFile, repositoryRelativePath } from "../layers.ts";
import { agentMayNameVendor } from "../vendor-policy.ts";

/** The layers that ship, apart from adapters, which are the place for this. */
const noLoaders: ReadonlySet<string> = new Set([
  "agent",
  "app",
  "compose",
  "config",
  "core",
  "db",
  "shared",
  "web",
]);
const loaders: ReadonlySet<string> = new Set(["createRequire", "require"]);
const loaderModules = /^(?:node:)?module$/u;
const network: ReadonlySet<string> = new Set([
  "EventSource",
  "WebSocket",
  "XMLHttpRequest",
  "fetch",
]);
const globalObjects: ReadonlySet<string> = new Set([
  "global",
  "globalThis",
  "self",
  "window",
]);

/** Where an identifier names something rather than reading it. */
const namingParents: ReadonlySet<string> = new Set([
  "ArrayPattern",
  "AssignmentPattern",
  "ClassDeclaration",
  "ClassExpression",
  "FunctionDeclaration",
  "FunctionExpression",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
  "ImportSpecifier",
  "LabeledStatement",
  "MethodDefinition",
  "PropertyDefinition",
  "RestElement",
  "TSAbstractMethodDefinition",
  "TSAbstractPropertyDefinition",
  "TSDeclareFunction",
  "TSFunctionType",
  "TSImportEqualsDeclaration",
  "TSInterfaceDeclaration",
  "TSMethodSignature",
  "TSModuleDeclaration",
  "TSParameterProperty",
  "TSPropertySignature",
  "TSQualifiedName",
  "TSTypeAliasDeclaration",
  "TSTypeAnnotation",
  "TSTypeParameter",
  "TSTypeQuery",
  "TSTypeReference",
]);

/** Whether this identifier reads a value at runtime, rather than naming a key or a type. */
function isRuntimeRead(
  node:
    | ESTree.IdentifierName
    | ESTree.IdentifierReference
    | ESTree.BindingIdentifier
    | ESTree.LabelIdentifier
    | ESTree.TSThisParameter
    | ESTree.TSIndexSignatureName
) {
  const { parent } = node;
  if (namingParents.has(parent.type)) {
    // A default value is read, and only its left side names something.
    return parent.type === "AssignmentPattern" && parent.right === node;
  }
  if (parent.type === "MemberExpression") {
    return parent.object === node || parent.computed;
  }
  if (parent.type === "Property") {
    if (parent.parent.type === "ObjectPattern") return false;
    return parent.value === node || parent.computed;
  }
  if (parent.type === "VariableDeclarator") return parent.init === node;
  if (parent.type === "ArrowFunctionExpression") return parent.body === node;
  return true;
}

function keyOf(node: ESTree.Node, computed: boolean) {
  if (!computed) return node.type === "Identifier" ? node.name : undefined;
  return isStringLiteral(node) ? node.value : undefined;
}

/**
 * What an import rule cannot see. A `require` takes a path the layer law never reads, and a
 * `fetch` reaches a vendor from a host built at runtime, with no gate, no declaration and
 * no market. Only an adapter loads or calls out, because that is what a port is for.
 */
export const noRuntimeReachRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban require and createRequire outside adapters, and calling the network from core or agent.",
    },
    messages: {
      loader:
        "{{owner}} cannot use {{name}}: what it loads is out of the layer law's sight. Use an import.",
      network:
        "{{owner}} cannot reach the network with {{name}}. Go through a port, which is gated and declared.",
    },
    schema: [],
  },
  createOnce(context) {
    let owner = "";
    let bansLoaders = false;
    let bansNetwork = false;

    const report = (
      node: ESTree.Node,
      messageId: "loader" | "network",
      name: string
    ) => {
      context.report({ node, messageId, data: { owner, name } });
    };

    return {
      before() {
        const relative = repositoryRelativePath(
          context.filename,
          path.resolve(context.cwd)
        );
        const [root] = relative?.split(path.sep) ?? [];
        owner = root ?? "";
        const inProduction =
          relative !== undefined && !isTestFile(relative) && root !== undefined;
        bansLoaders = inProduction && noLoaders.has(owner);
        bansNetwork =
          inProduction &&
          (owner === "core" ||
            (owner === "agent" && !agentMayNameVendor(relative)));
      },
      ImportDeclaration(node) {
        if (bansLoaders && loaderModules.test(node.source.value)) {
          report(node.source, "loader", node.source.value);
        }
      },
      Identifier(node) {
        if (bansLoaders && loaders.has(node.name) && isRuntimeRead(node)) {
          report(node, "loader", node.name);
        }
        if (bansNetwork && network.has(node.name) && isRuntimeRead(node)) {
          report(node, "network", node.name);
        }
      },
      MemberExpression(node) {
        if (
          node.object.type !== "Identifier" ||
          !globalObjects.has(node.object.name)
        ) {
          return;
        }
        const key = keyOf(node.property, node.computed);
        if (key === undefined) return;
        if (bansLoaders && loaders.has(key)) {
          report(node, "loader", `${node.object.name}.${key}`);
        }
        if (bansNetwork && network.has(key)) {
          report(node, "network", `${node.object.name}.${key}`);
        }
      },
    };
  },
});
