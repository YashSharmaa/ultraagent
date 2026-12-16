import { defineRule } from "@oxlint/plugins";
import type { ESTree, Scope } from "@oxlint/plugins";

import { userWordsLeftIn } from "../owners.ts";
import { contentIsWritten, literalValue, shippingFile } from "../written.ts";
import { SlotReader, unwrapped, worst } from "./no-written-trusted-slot.ts";
import type { Reading, Resolve } from "./no-written-trusted-slot.ts";

/**
 * Where registry batch 6 left no word a model reads written in code, so every shipping file there
 * is read whole: the adapters, the ports (the route model's wire among them) and the composition
 * root.
 */
const readFolders: readonly string[] = ["adapters/", "core/ports/", "compose/"];

/**
 * Where the agent's and core's own messages stand (the registry release's fix, decision PRG214):
 * their user parts, a message's content and a part's text, are read too, and nothing else of this
 * rule's (a told field there is a person's or a page's, a tool's words are
 * `no-unregistered-model-text`'s, and system parts are `no-written-system-message`'s). Most of them
 * frame a person's or a page's words as data (batch 2, PRG40), and some held sentences of our own
 * written in code (PRG200 named four; two are seeds now). What stands there still is named by its
 * file and its very words in `userWordsLeft` (`tools/oxlint/registry/owners.ts`), a list that only
 * shrinks, each as many times as it is listed: anything else, a new sentence among it, is an error.
 */
const partFolders: readonly string[] = ["agent/", "core/"];

/** The roles whose messages `no-written-system-message` reads already, in every layer. */
const systemRoles: ReadonlySet<string> = new Set(["developer", "system"]);

/** The parts whose `text` a model reads, in every vendor format these files speak. */
const textParts: ReadonlySet<string> = new Set([
  "input_text",
  "output_text",
  "text",
]);

/**
 * A vendor's fields that tell a model what to do: OpenAI's and Jev's `instructions`, a system
 * prompt, a call agent's first words, each read as words or as parts of words.
 */
const toldFields: ReadonlySet<string> = new Set([
  "first_message",
  "instructions",
  "system",
]);

/**
 * In an adapter, `prompt` too: a completion's, a call agent's, a sound's. A port's `prompt` is a
 * line a person reads beside a button (`core/ports/channel.ts`), so it is read in adapters alone.
 */
const adapterToldFields: ReadonlySet<string> = new Set(["prompt"]);

/**
 * A model request's input (OpenAI's Responses API takes words or a list of items there, and its
 * embeddings and speech their texts), read as a told field where the object names its `model`
 * beside it (batch 6's second cold check, decision PRG202). An `input` with no model beside it is
 * no model's: a browser's method, a price, a tool call's arguments.
 */
const inputField = "input";
const modelField = "model";

/** What a model is told each answer means, an object of words by answer (Jev's `criteria`). */
const criteriaField = "criteria";

/** The array methods whose result holds the parts they were called on, and `concat`'s too. */
const partMethods: ReadonlySet<string> = new Set([
  "concat",
  "filter",
  "flat",
  "slice",
  "toReversed",
  "toSorted",
]);

/**
 * A tool a model is offered on a call, in the formats these files speak (OpenAI's `parameters`,
 * Anthropic's `input_schema`, the route's `inputSchema`): its `description` beside the schema of
 * its arguments, or beside a function tool's type (PRG202).
 */
const toolSchemas: ReadonlySet<string> = new Set([
  "inputSchema",
  "input_schema",
  "parameters",
]);

/** JSON Schema's keywords that hold one schema, a schema by name, or a list of schemas. */
const oneSchema: ReadonlySet<string> = new Set([
  "additionalItems",
  "additionalProperties",
  "contains",
  "else",
  "if",
  "items",
  "not",
  "propertyNames",
  "then",
  "unevaluatedItems",
  "unevaluatedProperties",
]);
const namedSchemas: ReadonlySet<string> = new Set([
  "$defs",
  "definitions",
  "dependentSchemas",
  "patternProperties",
  "properties",
]);
const listedSchemas: ReadonlySet<string> = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems",
]);

/** How a form or a query takes a field: a FormData's, a URLSearchParams', a Headers'. */
const fieldSetters: ReadonlySet<string> = new Set(["append", "set"]);

/** What makes a URL's query, a request's headers or a map of the code's own, none a model's form. */
const notForms: ReadonlySet<string> = new Set([
  "Headers",
  "Map",
  "URL",
  "URLSearchParams",
  "WeakMap",
]);
const notFormMembers: ReadonlySet<string> = new Set([
  "headers",
  "searchParams",
]);

/** How deep a value is followed through parts and holders before it reads as unread. */
const deepest = 8;

/**
 * An object literal's own member: a value, or a method, getter or setter. Both are a `Property` node,
 * which @oxlint/plugins' types tell apart at 1.97.0 (at 1.80.0 they were one type).
 */
type Member = ESTree.ObjectProperty | ESTree.ObjectMethodProperty;

/** An object's properties by the key the rule can read: its name, or a computed key's string. */
function keyedOf(reader: SlotReader, node: ESTree.ObjectExpression) {
  const keyed = new Map<string, Member>();
  for (const property of node.properties) {
    if (property.type !== "Property") continue;
    const key = reader.keyOf(property);
    if (key !== undefined) keyed.set(key, property);
  }
  return keyed;
}

type Keyed = ReadonlyMap<string, Member>;

/**
 * How sure the rule is that a model reads a place (PRG202). `said`: the object says so itself, by
 * a role beside its content, a text part's literal type or a told field's name, so a value the
 * rule cannot follow back fails closed. `inferred`: only a spread, a type that is not a literal or
 * a field set after the object was made says so, and the object may be anything that carries a
 * text (the browser's page reading, `{ ...main, text }`), so words written in code are refused and
 * a value the rule cannot follow back passes.
 */
type Sureness = "inferred" | "said";

function spreads(node: ESTree.ObjectExpression) {
  return node.properties.some((property) => property.type === "SpreadElement");
}

/**
 * Whether an object is a message (PRG202): content beside a role, whatever the role is (a
 * literal, a name, a path into another message), which it says; or content beside a spread that
 * may bring a role in, as a copy of a message with new content is written (`{ ...message,
 * content }`), which is inferred.
 */
function asMessage(
  keyed: Keyed,
  node: ESTree.ObjectExpression
): Sureness | undefined {
  if (!keyed.has("content")) return undefined;
  if (keyed.has("role")) return "said";
  return spreads(node) ? "inferred" : undefined;
}

/**
 * The kind a part is, where an object is one whose `text` a model reads: a text part by its
 * literal type, which it says; or any object with `text` whose type is not written as a literal,
 * or that a spread may give one (`{ ...part, text }`, PRG202), which is inferred. A `text` that is
 * an object is a chat app's message to a person (`{ type: "text", text: { body } }`).
 */
function asPart(
  keyed: Keyed,
  node: ESTree.ObjectExpression
): { readonly kind: string; readonly sure: Sureness } | undefined {
  const text = keyed.get("text");
  if (text === undefined || unwrapped(text.value).type === "ObjectExpression") {
    return undefined;
  }
  const type = keyed.get("type");
  const kind = type === undefined ? undefined : literalValue(type.value);
  if (kind !== undefined && textParts.has(kind)) return { kind, sure: "said" };
  if (kind !== undefined) {
    return spreads(node) ? { kind, sure: "inferred" } : undefined;
  }
  return type !== undefined || spreads(node)
    ? { kind: "text", sure: "inferred" }
    : undefined;
}

/** A reading at a place the rule infers a model reads: words fail, and nothing else does. */
function asSure(reading: Reading, sure: Sureness): Reading {
  return sure === "said" || reading === "words" ? reading : "data";
}

/** Whether an object is a tool a model is offered on a call (PRG202). */
function isTool(keyed: Keyed) {
  if (!keyed.has("description")) return false;
  const type = keyed.get("type");
  return (
    [...toolSchemas].some((name) => keyed.has(name)) ||
    (type !== undefined && literalValue(type.value) === "function")
  );
}

/** What a value stands in, past any `as`, `satisfies`, `!` or parentheses around it. */
function outside(node: ESTree.Node): ESTree.Node | null {
  const { parent } = node;
  if (parent === null) return null;
  return unwrapped(parent) === node ? outside(parent) : parent;
}

/** A property's value as words, or unread where it is a getter or a method, which runs code. */
function propertyReading(
  property: Member,
  read: (value: ESTree.Node) => Reading
): Reading {
  return property.kind !== "init" || property.method
    ? "unread"
    : read(property.value);
}

/** A member's name: written, or a computed key's string where the rule can read one. */
function memberName(reader: SlotReader, node: ESTree.MemberExpression) {
  if (node.computed) return reader.stringOf(node.property);
  return node.property.type === "Identifier" ? node.property.name : undefined;
}

/** One part: the words of its `text` and of any part it spreads in, or itself where it is words. */
function partReading(
  reader: SlotReader,
  node: ESTree.Node,
  depth: number
): Reading {
  if (depth > deepest) return "unread";
  const value = unwrapped(node);
  if (value.type === "ObjectExpression") {
    const readings: Reading[] = [];
    for (const property of value.properties) {
      if (property.type === "SpreadElement") {
        readings.push(partReading(reader, property.argument, depth + 1));
      } else if (reader.keyOf(property) === "text") {
        readings.push(propertyReading(property, (text) => reader.slot(text)));
      }
    }
    return worst(readings);
  }
  const held = reader.holder(value);
  if (held !== undefined && held !== value) {
    return partsReading(reader, held, depth + 1);
  }
  return reader.slot(value);
}

/** Content, or a told field's value: words, a part, or a list of parts each read as a part. */
function partsReading(
  reader: SlotReader,
  node: ESTree.Node,
  depth: number
): Reading {
  if (depth > deepest) return "unread";
  const value = unwrapped(node);
  switch (value.type) {
    case "ArrayExpression":
      return worst(
        value.elements.map((element) => {
          if (element === null) return "data";
          return element.type === "SpreadElement"
            ? partsReading(reader, element.argument, depth + 1)
            : partReading(reader, element, depth + 1);
        })
      );
    case "ObjectExpression":
      return partReading(reader, value, depth + 1);
    case "ConditionalExpression":
      return worst([
        partsReading(reader, value.consequent, depth + 1),
        partsReading(reader, value.alternate, depth + 1),
      ]);
    case "LogicalExpression":
      return worst([
        partsReading(reader, value.left, depth + 1),
        partsReading(reader, value.right, depth + 1),
      ]);
    case "AwaitExpression":
      return partsReading(reader, value.argument, depth + 1);
    case "CallExpression": {
      // Parts a method hands back are the parts it was called on, and `concat`'s are its too.
      const { callee } = value;
      if (
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property.type === "Identifier" &&
        partMethods.has(callee.property.name)
      ) {
        const joins = callee.property.name === "concat";
        return worst([
          partsReading(reader, callee.object, depth + 1),
          ...value.arguments.map((argument) => {
            if (argument.type === "SpreadElement") {
              return partsReading(reader, argument.argument, depth + 1);
            }
            return joins ? partsReading(reader, argument, depth + 1) : "data";
          }),
        ]);
      }
      return reader.slot(value);
    }
    default: {
      const held = reader.holder(value);
      if (held !== undefined && held !== value) {
        return partsReading(reader, held, depth + 1);
      }
      return reader.slot(value);
    }
  }
}

/**
 * The descriptions a tool's schema of its arguments writes, each with how it reads (PRG202): a
 * schema written here is walked by JSON Schema's own keywords, so a property named `description`
 * is a name and not words; one the code read (a parameter's, a call's) is data; one the rule
 * cannot follow back is unread.
 */
function schemaReadings(
  reader: SlotReader,
  node: ESTree.Node,
  depth: number
): readonly (readonly [ESTree.Node, Reading])[] {
  if (depth > deepest) return [[node, "unread"]];
  const held = reader.holder(node);
  if (held === undefined) {
    const reading = reader.slot(node);
    return reading === "data" ? [] : [[node, reading]];
  }
  if (held.type === "ArrayExpression") {
    return held.elements.flatMap((element) =>
      element === null
        ? []
        : schemaReadings(
            reader,
            element.type === "SpreadElement" ? element.argument : element,
            depth + 1
          )
    );
  }
  if (held.type !== "ObjectExpression") return [];
  const found: (readonly [ESTree.Node, Reading])[] = [];
  for (const property of held.properties) {
    if (property.type === "SpreadElement") {
      found.push(...schemaReadings(reader, property.argument, depth + 1));
      continue;
    }
    const key = reader.keyOf(property);
    if (key === "description") {
      found.push([
        property,
        propertyReading(property, (value) => reader.slot(value)),
      ]);
    } else if (key !== undefined && oneSchema.has(key)) {
      found.push(...schemaReadings(reader, property.value, depth + 1));
    } else if (key !== undefined && listedSchemas.has(key)) {
      found.push(...schemaReadings(reader, property.value, depth + 1));
    } else if (key !== undefined && namedSchemas.has(key)) {
      found.push(...namedReadings(reader, property.value, depth + 1));
    }
  }
  return found;
}

/** A map of schemas by name (`properties`): each value a schema, each key a name. */
function namedReadings(
  reader: SlotReader,
  node: ESTree.Node,
  depth: number
): readonly (readonly [ESTree.Node, Reading])[] {
  if (depth > deepest) return [[node, "unread"]];
  const held = reader.holder(node);
  if (held === undefined) {
    const reading = reader.slot(node);
    return reading === "data" ? [] : [[node, reading]];
  }
  if (held.type !== "ObjectExpression") return [];
  return held.properties.flatMap((property) =>
    property.type === "SpreadElement"
      ? namedReadings(reader, property.argument, depth + 1)
      : schemaReadings(reader, property.value, depth + 1)
  );
}

/**
 * Words a model reads, written in an adapter's, a port's or the composition's code (registry batch
 * 6's cold checks, decisions PRG200 and PRG202). Batch 6 moved every such word into the registry: an
 * adapter reads them for each call (`AdapterDeps.prompts`) and puts `registeredWords` of them on the
 * wire, inside its own framing. This reads where they go, whatever vendor's format it is: a
 * message's content, of any role, a message being content beside a role of any kind or beside a
 * spread (`{ ...message, content }`); a part's `text`, a part being a text part by its literal type
 * or any object with `text` beside a type that is not a literal or a spread (`{ ...part, text }`); a
 * field that tells a model what to do (`instructions`, `system`, `first_message`, in an adapter
 * `prompt`, and a request's `input` beside its `model`); Jev's `criteria`; a tool's description and
 * those its argument schema writes; each of those set on an object after it is made (`body.
 * instructions = ...`, `Object.assign`) and a form's field (`form.set("prompt", ...)`). Each value is
 * read as `no-written-trusted-slot` reads one (PRG96, PRG99): a string or a template with a letter
 * or a digit in its own text is words, followed through a const, a condition, a `+`, an array, a
 * path into an object or an array written here, a method called on words and what a method writes
 * into its result (`concat`'s arguments, a join's separator, a replacement); a parameter, a property
 * of one and a call's result are data, so a frame (a function the adapter writes its vendor's format
 * in, around the registry's words or a person's) is the adapter's, as design D6 keeps it; a `let`,
 * an import, a global and anything else it cannot follow back are unread, and fail closed where
 * the object says a model reads it (a role, a text part's type, a told field's name). Where only a
 * spread, a type that is not a literal or a field set later says so, the object may carry any text
 * (the browser's page reading), so written words fail there and an unread value passes. A system
 * or developer message whose words are written right there is left to `no-written-system-message`,
 * which reports it already. What it does not read is named in PRG202.
 */
export const noWrittenAdapterWordsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban words a model reads written in an adapter's, a port's or the composition's code, outside the prompt registry.",
    },
    messages: {
      writtenWords:
        "Words a model reads ({{where}}) are written in the code, with no artifact. Read them from the registry's words for the call (AdapterDeps.prompts) and put registeredWords of them on the wire.",
      unreadWords:
        "Words a model reads ({{where}}) come from a value this rule cannot follow back to data in this file (a let, an import, a global, a function), so they could be written in code. Read them from the registry's words for the call, or hand them in as a parameter or a call's result.",
    },
    schema: [],
  },
  createOnce(context) {
    let checked = false;
    let inAdapter = false;
    // In `agent/` and the rest of `core/`: user parts alone, and the list's words excused.
    let partsOnly = false;
    let relative = "";
    // How many of this file's user parts each listed set of words has stood for.
    let used = new Map<string, number>();

    const resolve: Resolve = (node) => {
      if (node.type !== "Identifier") return undefined;
      for (
        let scope: Scope | null = context.sourceCode.getScope(node);
        scope !== null;
        scope = scope.upper
      ) {
        const found = scope.set.get(node.name);
        if (found !== undefined) return found;
      }
      return undefined;
    };

    /** A field of this object that tells a model what to do. */
    const told = (key: string, keyed: Keyed) =>
      toldFields.has(key) ||
      (inAdapter && adapterToldFields.has(key)) ||
      (key === inputField && keyed.has(modelField));

    /**
     * A field set on an object the rule does not see whole, by an assignment or a form's setter:
     * an `input` in an adapter is read there too, since what holds it cannot be seen.
     */
    const toldWhenSet = (key: string) =>
      toldFields.has(key) ||
      (inAdapter && (adapterToldFields.has(key) || key === inputField));

    /** What a name in this file was given, where it is one `const` with a value. */
    const givenTo = (node: ESTree.Node): ESTree.Node | undefined => {
      const variable = resolve(node);
      if (variable?.defs.length !== 1) return undefined;
      const [definition] = variable.defs;
      if (definition?.type !== "Variable") return undefined;
      const declarator = definition.node;
      const declaration = definition.parent;
      if (
        declarator.type !== "VariableDeclarator" ||
        declarator.id.type !== "Identifier" ||
        declaration?.type !== "VariableDeclaration" ||
        declaration.kind !== "const" ||
        declarator.init === null
      ) {
        return undefined;
      }
      return declarator.init;
    };

    /** A URL's query, a request's headers or a map, made or named so in this file: no model's form. */
    const notAForm = (node: ESTree.Node, depth = 0): boolean => {
      const value = unwrapped(node);
      if (value.type === "MemberExpression") {
        return (
          !value.computed &&
          value.property.type === "Identifier" &&
          notFormMembers.has(value.property.name)
        );
      }
      if (value.type === "NewExpression") {
        return (
          value.callee.type === "Identifier" && notForms.has(value.callee.name)
        );
      }
      if (value.type !== "Identifier" || depth > deepest) return false;
      const given = givenTo(value);
      return given !== undefined && notAForm(given, depth + 1);
    };

    /**
     * A part written inline in a told field or in the content of a message that says it is one,
     * which is read whole there. In a message only inferred, each part is read on its own, so a
     * text part that says it is one still fails closed.
     */
    const readWhole = (reader: SlotReader, node: ESTree.ObjectExpression) => {
      let holder = outside(node);
      if (holder?.type === "ArrayExpression") holder = outside(holder);
      if (holder?.type !== "Property") return false;
      const object = holder.parent;
      if (object.type !== "ObjectExpression") return false;
      const property = object.properties.find((each) => each === holder);
      if (property?.type !== "Property") return false;
      const key = reader.keyOf(property);
      if (key === undefined) return false;
      const keyed = keyedOf(reader, object);
      return key === "content"
        ? asMessage(keyed, object) === "said"
        : told(key, keyed);
    };

    /** Whether the list names these words for this file, once more than they have stood yet. */
    const listedHere = (value: ESTree.Node | undefined) => {
      if (value === undefined) return false;
      const words = context.sourceCode.getText(value);
      const allowed = (userWordsLeftIn(relative)?.words ?? []).filter(
        (each) => each === words
      ).length;
      const count = (used.get(words) ?? 0) + 1;
      used.set(words, count);
      return count <= allowed;
    };

    const report = (
      node: ESTree.Node,
      reading: Reading,
      where: string,
      value?: ESTree.Node
    ) => {
      if (reading === "data") return;
      if (partsOnly && listedHere(value)) return;
      context.report({
        node,
        messageId: reading === "words" ? "writtenWords" : "unreadWords",
        data: { where },
      });
    };

    /**
     * A field set on an object after it is made, or a form's: a told field's name says a model
     * reads it, and a content or a text set so is inferred, since nothing shows what it is set on.
     */
    const setAfter = (
      reader: SlotReader,
      node: ESTree.Node,
      key: string,
      value: ESTree.Node,
      how: string
    ) => {
      if (key === "content") {
        report(
          node,
          asSure(partsReading(reader, value, 0), "inferred"),
          `message content, ${how}`,
          value
        );
      } else if (key === "text") {
        if (unwrapped(value).type === "ObjectExpression") return;
        report(
          node,
          asSure(reader.slot(value), "inferred"),
          `a part's text, ${how}`,
          value
        );
      } else if (partsOnly) {
        return;
      } else if (toldWhenSet(key)) {
        report(node, partsReading(reader, value, 0), `${key}, ${how}`);
      } else if (key === criteriaField) {
        report(node, reader.slot(value), `${key}, ${how}`);
      }
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        const whole = readFolders.some((folder) =>
          file.relative.startsWith(folder)
        );
        partsOnly =
          !whole &&
          partFolders.some((folder) => file.relative.startsWith(folder));
        checked = file.ships && (whole || partsOnly);
        inAdapter = file.relative.startsWith("adapters/");
        relative = file.relative;
        used = new Map();
      },
      ObjectExpression(node) {
        if (!checked) return;
        const reader = new SlotReader(resolve, () => "unread", "wire");
        const keyed = keyedOf(reader, node);

        // A message, of any role: its content, words or parts. A system or developer message
        // whose words are written right there `no-written-system-message` reports already, by
        // the same reading (`contentIsWritten`), so it is reported once.
        const content = keyed.get("content");
        const message = asMessage(keyed, node);
        if (content !== undefined && message !== undefined) {
          const roleProperty = keyed.get("role");
          const role =
            roleProperty === undefined
              ? undefined
              : literalValue(roleProperty.value);
          if (
            !(
              role !== undefined &&
              systemRoles.has(role) &&
              contentIsWritten(content.value)
            )
          ) {
            report(
              node,
              asSure(
                propertyReading(content, (value) =>
                  partsReading(reader, value, 0)
                ),
                message
              ),
              role === undefined
                ? "message content"
                : `${role} message content`,
              content.value
            );
          }
        }

        // A part no message or told field reads whole: its `text`, as words.
        const part = asPart(keyed, node);
        const text = keyed.get("text");
        if (
          part !== undefined &&
          text !== undefined &&
          !readWhole(reader, node)
        ) {
          report(
            node,
            asSure(
              propertyReading(text, (value) => reader.slot(value)),
              part.sure
            ),
            `${part.kind} part`,
            text.value
          );
        }

        // In the agent's and core's files, their user parts alone (PRG214).
        if (partsOnly) return;

        // A field that tells a model what to do, and what each of its answers means.
        for (const property of node.properties) {
          if (property.type !== "Property") continue;
          const key = reader.keyOf(property);
          if (key === undefined) continue;
          if (told(key, keyed)) {
            report(
              property,
              propertyReading(property, (value) =>
                partsReading(reader, value, 0)
              ),
              key
            );
          } else if (key === criteriaField) {
            report(
              property,
              propertyReading(property, (value) => reader.slot(value)),
              key
            );
          }
        }

        // A tool a model is offered: its description, and each its argument schema writes.
        const description = keyed.get("description");
        if (description !== undefined && isTool(keyed)) {
          report(
            description,
            propertyReading(description, (value) => reader.slot(value)),
            "a tool's description"
          );
          for (const name of toolSchemas) {
            const schema = keyed.get(name);
            if (schema === undefined) continue;
            for (const [at, reading] of schemaReadings(
              reader,
              schema.value,
              0
            )) {
              report(at, reading, "a tool's argument description");
            }
          }
        }
      },
      AssignmentExpression(node) {
        if (!checked) return;
        const target = unwrapped(node.left);
        if (target.type !== "MemberExpression") return;
        const reader = new SlotReader(resolve, () => "unread", "wire");
        const key = memberName(reader, target);
        if (key === undefined) return;
        setAfter(reader, node, key, node.right, "set after the object is made");
      },
      CallExpression(node) {
        if (!checked) return;
        const { callee } = node;
        if (callee.type !== "MemberExpression") return;
        const reader = new SlotReader(resolve, () => "unread", "wire");
        const method = memberName(reader, callee);
        if (method === undefined) return;

        // `Object.assign` sets a message's content or a part's text on an object already made;
        // an object it is handed that is a message or a part is read as one where it is written.
        const on = unwrapped(callee.object);
        if (
          method === "assign" &&
          on.type === "Identifier" &&
          on.name === "Object"
        ) {
          for (const source of node.arguments.slice(1)) {
            const held =
              source.type === "SpreadElement"
                ? undefined
                : reader.holder(source);
            if (held?.type !== "ObjectExpression") continue;
            const keyed = keyedOf(reader, held);
            for (const key of ["content", "text"] as const) {
              const property = keyed.get(key);
              if (property === undefined) continue;
              // A message or a part handed whole is read where it is written, as one.
              const readThere =
                key === "content"
                  ? asMessage(keyed, held) !== undefined
                  : asPart(keyed, held) !== undefined;
              if (readThere || property.kind !== "init" || property.method) {
                continue;
              }
              setAfter(reader, property, key, property.value, "assigned");
            }
          }
          return;
        }

        // A form's field (`form.set("prompt", ...)`), on anything but a URL's query or headers.
        if (partsOnly || !fieldSetters.has(method)) return;
        const [field, value] = node.arguments;
        if (
          field === undefined ||
          value === undefined ||
          field.type === "SpreadElement" ||
          value.type === "SpreadElement"
        ) {
          return;
        }
        const key = reader.stringOf(field);
        if (key === undefined || key === "content" || key === "text") return;
        if (notAForm(callee.object)) return;
        setAfter(reader, node, key, value, "a form's field");
      },
    };
  },
});
