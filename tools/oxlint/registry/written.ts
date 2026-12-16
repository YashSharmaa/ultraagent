import path from "node:path";

import type { ESTree } from "@oxlint/plugins";

import { isTestFile, repositoryRelativePath } from "../architecture/layers.ts";
import { isStringLiteral } from "../shared/literals.ts";

/** The layers that ship. A test, a script, an eval and these tools are not read. */
export const shippingLayers: ReadonlySet<string> = new Set([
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

/** A value with any `as`, `satisfies` or `!` taken off, which change nothing it says. */
function unwrapped(node: ESTree.Node): ESTree.Node {
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression"
  ) {
    return unwrapped(node.expression);
  }
  return node;
}

/** Words written in the code itself: a string or a template literal, the two the type cannot stop. */
export function isWrittenWords(node: ESTree.Node | null | undefined) {
  if (!node) return false;
  const value = unwrapped(node);
  return isStringLiteral(value) || value.type === "TemplateLiteral";
}

function keyName(property: ESTree.ObjectPropertyKind) {
  if (property.type !== "Property" || property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  return isStringLiteral(property.key) ? property.key.value : undefined;
}

export function valueOf(node: ESTree.ObjectExpression, name: string) {
  for (const property of node.properties) {
    if (property.type === "Property" && keyName(property) === name) {
      return property.value;
    }
  }
  return undefined;
}

export function literalValue(node: ESTree.Node | undefined) {
  if (node === undefined) return undefined;
  const value = unwrapped(node);
  return isStringLiteral(value) ? value.value : undefined;
}

/** A file's path from the repository's root, with forward slashes, or undefined outside it. */
export function relativeOf(filename: string, cwd: string) {
  const found = repositoryRelativePath(filename, path.resolve(cwd));
  return found === undefined
    ? undefined
    : { relative: found.split(path.sep).join("/"), test: isTestFile(found) };
}

/**
 * A file's path from the repository's root, and whether it ships: the registry's rules read the
 * code that runs, and no test, script, eval or tool.
 */
export function shippingFile(filename: string, cwd: string) {
  const found = relativeOf(filename, cwd);
  const [root] = (found?.relative ?? "").split("/");
  return {
    relative: found?.relative ?? "",
    ships:
      found !== undefined &&
      root !== undefined &&
      shippingLayers.has(root) &&
      !found.test,
  };
}

/** A message's content as words in the code: a string, or text parts that are. */
export function contentIsWritten(content: ESTree.Node | undefined) {
  if (content === undefined) return false;
  if (isWrittenWords(content)) return true;
  if (content.type !== "ArrayExpression") return false;
  return content.elements.some(
    (element) =>
      element?.type === "ObjectExpression" &&
      isWrittenWords(valueOf(element, "text"))
  );
}
