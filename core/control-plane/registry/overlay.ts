/**
 * A tool's overlay only narrows its own schema (design 2.2). The ceiling is the JSON schema of the
 * tool's zod input, which stays in code; the overlay may take values off an enum, bring a maximum
 * down, put a minimum up, or hide a field that is optional. Anything else, a field the ceiling does
 * not have, a wider bound, a hidden required field, is refused, as `set` refuses a loosening.
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "../types";
import type { FieldOverlay, ToolOverlay } from "./types";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return value instanceof Object && !Array.isArray(value);
}

function numberAt(node: JsonObject, key: string) {
  return z.number().safeParse(node[key]).data;
}

/** The ceiling's node for a dotted path, and whether its parent requires it. */
function fieldOf(ceiling: JsonObject, path: string) {
  let node: JsonObject = ceiling;
  let required = false;
  for (const segment of path.split(".")) {
    const properties = node.properties;
    if (!isObject(properties) || !Object.hasOwn(properties, segment)) {
      return undefined;
    }
    const next = properties[segment];
    if (!isObject(next)) return undefined;
    const listed = node.required;
    required = Array.isArray(listed) && listed.includes(segment);
    node = next;
  }
  return { node, required };
}

function boundIssues(
  path: string,
  node: JsonObject,
  overlay: FieldOverlay
): readonly string[] {
  const issues: string[] = [];
  const above = (key: "maximum" | "maxLength" | "maxItems") => {
    const given = overlay[key];
    const ceiling = numberAt(node, key);
    if (given !== undefined && ceiling !== undefined && given > ceiling) {
      issues.push(
        `${path}: ${key} ${String(given)} is above the schema's ${String(ceiling)}.`
      );
    }
  };
  above("maximum");
  above("maxLength");
  above("maxItems");
  const minimum = numberAt(node, "minimum");
  if (
    overlay.minimum !== undefined &&
    minimum !== undefined &&
    overlay.minimum < minimum
  ) {
    issues.push(
      `${path}: minimum ${String(overlay.minimum)} is below the schema's ${String(minimum)}.`
    );
  }
  return issues;
}

function enumIssues(path: string, node: JsonObject, values: readonly string[]) {
  const ceiling = node.enum;
  if (Array.isArray(ceiling)) {
    return values
      .filter((value) => !ceiling.includes(value))
      .map((value) => `${path}: "${value}" is not one of the schema's values.`);
  }
  return node.type === "string"
    ? []
    : [`${path}: only words can be narrowed to a list of values.`];
}

/** Why an overlay does not only narrow its ceiling. Empty means it does. */
export function overlayIssues(
  ceiling: JsonObject,
  overlay: ToolOverlay
): readonly string[] {
  const issues: string[] = [];
  for (const [path, field] of Object.entries(overlay)) {
    const found = fieldOf(ceiling, path);
    if (!found) {
      issues.push(`${path}: the schema has no such field.`);
      continue;
    }
    if (field.hide === true && found.required) {
      issues.push(`${path}: a required field cannot be hidden.`);
    }
    if (field.enum !== undefined) {
      issues.push(...enumIssues(path, found.node, field.enum));
    }
    issues.push(...boundIssues(path, found.node, field));
  }
  return issues;
}
