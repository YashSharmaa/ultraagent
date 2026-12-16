import path from "node:path";

import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { isTestFile, repositoryRelativePath } from "../layers.ts";

const contained = new Set(["adapters", "config", "core"]);
/** Where env is meant to be read, and the entry points that have to run first. */
const productionLayers = new Set([
  "adapters",
  "agent",
  "app",
  "compose",
  "config",
  "core",
  "db",
  "web",
]);
const globalObjects = new Set(["global", "globalThis", "self", "window"]);

function appliesTo(relativePath: string | undefined) {
  if (relativePath === undefined || isTestFile(relativePath)) return false;
  const [root] = relativePath.split(path.sep);
  return root !== undefined && contained.has(root);
}

/** Reaching `process` through the global object hides it from every other rule. */
function reachesThroughGlobals(relativePath: string | undefined) {
  if (relativePath === undefined || isTestFile(relativePath)) return false;
  const [root] = relativePath.split(path.sep);
  return root !== undefined && productionLayers.has(root);
}

function isProcessKey(node: ESTree.Node, computed: boolean) {
  if (!computed) return node.type === "Identifier" && node.name === "process";
  return node.type === "Literal" && node.value === "process";
}

/**
 * Core, config and adapters never read the environment themselves, whatever the
 * file is called. The env.ts exemption of `no-restricted-properties` is for
 * shared/environment, not a way for an adapter to grab another vendor's secret:
 * compose injects only the variables an adapter declared.
 */
export const noAmbientEnvironmentRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban process and import.meta.env in core/, config/ and adapters/. Compose injects what an adapter declared.",
    },
    messages: {
      ambientEnvironment:
        "{{name}} is not available here. Core stays pure, and compose injects the variables an adapter declared.",
    },
    schema: [],
  },
  createOnce(context) {
    let enabled = false;
    let throughGlobals = false;

    return {
      before() {
        const relative = repositoryRelativePath(
          context.filename,
          path.resolve(context.cwd)
        );
        enabled = appliesTo(relative);
        throughGlobals = reachesThroughGlobals(relative);
      },
      MemberExpression(node) {
        if (
          !throughGlobals ||
          node.object.type !== "Identifier" ||
          !globalObjects.has(node.object.name) ||
          !isProcessKey(node.property, node.computed)
        ) {
          return;
        }
        context.report({
          node,
          messageId: "ambientEnvironment",
          data: { name: `${node.object.name}.process` },
        });
      },
      VariableDeclarator(node) {
        if (
          !throughGlobals ||
          node.id.type !== "ObjectPattern" ||
          node.init?.type !== "Identifier" ||
          !globalObjects.has(node.init.name)
        ) {
          return;
        }
        for (const property of node.id.properties) {
          if (
            property.type === "Property" &&
            isProcessKey(property.key, property.computed)
          ) {
            context.report({
              node: property,
              messageId: "ambientEnvironment",
              data: { name: `${node.init.name}.process` },
            });
          }
        }
      },
      MetaProperty(node) {
        if (!enabled || node.meta.name !== "import") return;
        const parent = node.parent;
        if (
          parent.type === "MemberExpression" &&
          parent.object === node &&
          parent.property.type === "Identifier" &&
          parent.property.name === "env"
        ) {
          context.report({
            node: parent,
            messageId: "ambientEnvironment",
            data: { name: "import.meta.env" },
          });
        }
      },
      // Bare `process` covers process.env, process["env"], `const { env } = process`
      // and handing process to a helper. Property names and object keys are skipped.
      Identifier(node) {
        if (!enabled || node.name !== "process") return;
        const parent = node.parent;
        if (
          parent.type === "MemberExpression" &&
          parent.property === node &&
          !parent.computed
        ) {
          return;
        }
        if (
          parent.type === "Property" &&
          parent.key === node &&
          !parent.computed
        ) {
          return;
        }
        if (
          parent.type === "TSPropertySignature" ||
          parent.type === "PropertyDefinition"
        ) {
          return;
        }
        context.report({
          node,
          messageId: "ambientEnvironment",
          data: { name: "process" },
        });
      },
    };
  },
});
