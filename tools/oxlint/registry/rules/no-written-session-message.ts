import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import { modulesNamed } from "../modules.ts";
import { sessionMessagesLeftIn } from "../owners.ts";
import { shippingFile } from "../written.ts";
import {
  resolverOf,
  SlotReader,
  unwrapped,
} from "./no-written-trusted-slot.ts";

/** The module whose `registeredWords` alone turns registered text into a session's message. */
const registeredTextModule = "core/ports/registered-text";

/**
 * The door to eve's sinks and brands (registry batch 7b, decisions PRG231 and PRG234; since the fix
 * round's cold check, PRG265, the only module that calls eve's sinks at all): its `workerTurn` and
 * `theirTurn` take registered text alone, by its private field at run time as `registeredWords`
 * does, its `sessionWords` and `personWords` the same for a note or a recalled memory, and a send of
 * no turn (`undefined`) is a message with no words. Its senders hand eve only a turn it made, and
 * the workflow tools' `askAgent` (`./eve-brands.ts`) only a listed leftover's words.
 */
const doorModule = "agent/lib/registry/eve-words";
const brandsModule = "agent/lib/registry/eve-brands";

/** The door's own modules, which alone call eve's sinks, each after its check by class. */
const doorFiles: ReadonlySet<string> = new Set([
  `${doorModule}.ts`,
  `${brandsModule}.ts`,
]);

/** The names, by their module, whose call is the registry's words. */
const registeredCalls: ReadonlyMap<string, string> = new Map([
  ["registeredWords", registeredTextModule],
  ["sessionWords", doorModule],
  ["workerTurn", doorModule],
  ["theirTurn", doorModule],
  // Registered text for a person's session, on the ledger first (the cold check on batch 7b).
  ["personWords", doorModule],
]);

/**
 * The door's senders, by their module, with the place of the turn each hands a session: a
 * cross-channel send's fourth, every other's second (PRG265). A call to one sends a running session
 * its next message, as eve's own `send` did before the patch made it the door's alone.
 */
const doorSenders: ReadonlyMap<
  string,
  {
    readonly module: string;
    readonly at: number;
    /** Where the words stand in the message, for one that is an object (`askAgent`'s). */
    readonly words?: string;
  }
> = new Map([
  ["sendThrough", { module: doorModule, at: 3 }],
  ["sendFrom", { module: doorModule, at: 1 }],
  ["sendSession", { module: doorModule, at: 1 }],
  ["continueTurn", { module: doorModule, at: 1 }],
  ["askAgent", { module: brandsModule, at: 1, words: "words" }],
]);

/**
 * The calls that hand back a handle on a running session, whose `send` is its next message: eve's
 * cross-channel `to` (a schedule's and a tool's), a route's `from`, a route's or a delivery's
 * `attachSession`, and a tool's `agent` (a subagent's session).
 */
const handleCalls: ReadonlySet<string> = new Set([
  "agent",
  "attachSession",
  "from",
  "to",
]);

/**
 * The options only a session's `send` takes (eve's `SessionSendOptions`, a subagent's send and our
 * own `TurnSender`): an object that carries one says its call sends a session a message.
 */
const sessionOptions: ReadonlySet<string> = new Set([
  "auth",
  "context",
  "idempotencyKey",
  "outputSchema",
  "title",
  "turnPolicy",
]);

/** Words: a letter or a digit, which punctuation and white space between values are not. */
const wordy = /[\p{L}\p{N}]/u;

/** How a session's message reads: the registry's words, no words, words in code, or unread. */
type Message = "registered" | "none" | "words" | "unread";

const rank: Readonly<Record<Message, number>> = {
  registered: 0,
  none: 0,
  unread: 1,
  words: 2,
};

function worstOf(readings: Iterable<Message>): Message {
  let found: Message = "none";
  for (const reading of readings) {
    if (rank[reading] > rank[found]) found = reading;
  }
  return found;
}

/** A member's name, written as a name or a string. */
function memberName(node: ESTree.Node) {
  if (node.type !== "MemberExpression") return undefined;
  if (!node.computed && node.property.type === "Identifier") {
    return node.property.name;
  }
  return isStringLiteral(node.property) ? node.property.value : undefined;
}

function keyName(property: ESTree.ObjectPropertyKind) {
  if (property.type !== "Property" || property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  return isStringLiteral(property.key) ? property.key.value : undefined;
}

/**
 * Words a model reads written in code into a running session's message (registry batch 7,
 * decision PRG221): a hook's `ctx.continue(...)`, and the `send(...)` of a session's handle (eve's
 * `to(channel, target)`, a route's `from` and `attachSession`, a subagent's `ctx.agent(name)`, or
 * any `send` whose options are a session's: `auth`, `context`, `outputSchema`, `title`,
 * `turnPolicy`, `idempotencyKey`). The next turn's model reads that message as its input, as it
 * reads a person's, so it is held as a system message is: its message must be the registry's
 * words, `registeredWords(...)` of registered text (whose type only the registry mints, and which
 * refuses anything else at run time), or since registry batch 7b the door's `workerTurn(...)` or
 * `theirTurn(...)` of it, which refuse the same (PRG234), a send of no turn (the empty send that
 * wakes a session for an answer, `undefined`), or one `sessionMessagesLeft` names for its file by its
 * very words (a
 * person's or a model's own words handed on, a tool's result, and the workflow tools' messages a
 * later round moves, each with its row). Words written in code (through a const, a condition, a
 * template, a `+`, a method on words, a text part) are an error wherever they stand, a listed file
 * included; anything else, a call's result or a parameter above all, cannot be read back to the
 * registry, and fails closed: that is the road the cold check found code's words taking, a
 * builder in another module whose result went into the session as a string. Since the fix round's
 * cold check (PRG265) eve's sinks are the door's alone, which this does not read: it reads the
 * door's senders where they are called (`sendThrough`'s turn, and `sendFrom`'s, `sendSession`'s,
 * `continueTurn`'s and `askAgent`'s), each turn held as a message was, as a second layer beside
 * the types and the door's own checks by class.
 */
export const noWrittenSessionMessageRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban words written in code in a message sent into a running session.",
    },
    messages: {
      writtenMessage:
        "A session's message holds words written in code, which its model reads with no artifact. Send the registry's words: registeredWords(prompts.text(\"message/<name>\", values)).",
      unreadMessage:
        "This session message is neither the registry's words (registeredWords, or the door's workerTurn or theirTurn, of registered text), a send of no turn, nor one sessionMessagesLeft names for this file by its very words, so words written in code could reach a model unseen. Word it from a `message/` seed.",
    },
    schema: [],
  },
  createOnce(context) {
    let checked = false;
    let relative = "";
    // How many times each listed message has been sent in this file.
    let used = new Map<string, number>();
    const resolve = resolverOf(() => context.sourceCode);
    // What goes to the framework, read as batch 6 reads what goes on a vendor's wire (`wire`,
    // PRG202): a call's result is data unless it is a method on words written here or one that
    // writes what it is handed into its result, so a comparison's literal in a call's argument is
    // not words (PRG210), while `registeredWords(x).concat(" ...")` is.
    const reader = new SlotReader(resolve, () => "unread", "wire");
    const text = (node: ESTree.Node) => context.sourceCode.getText(node);

    /** What a name in this file holds, where a `const` gives it one. */
    const constOf = (node: ESTree.Node): ESTree.Node | undefined => {
      if (node.type !== "Identifier") return undefined;
      const variable = resolve(node);
      const [definition] = variable?.defs ?? [];
      if (definition === undefined || variable?.defs.length !== 1) {
        return undefined;
      }
      const declarator = definition.node;
      return declarator.type === "VariableDeclarator" &&
        declarator.id.type === "Identifier" &&
        declarator.parent.type === "VariableDeclaration" &&
        declarator.parent.kind === "const" &&
        declarator.init !== null
        ? declarator.init
        : undefined;
    };

    /** The name a callee is imported by from the module that exports it, by any local name. */
    const importedAs = (
      callee: ESTree.Node,
      names: ReadonlyMap<string, string>
    ) => {
      if (callee.type !== "Identifier") return false;
      const [definition] = resolve(callee)?.defs ?? [];
      if (definition?.type !== "ImportBinding") return false;
      const specifier = definition.node;
      const declaration = definition.parent;
      if (
        specifier.type !== "ImportSpecifier" ||
        declaration?.type !== "ImportDeclaration"
      ) {
        return false;
      }
      const imported =
        specifier.imported.type === "Identifier"
          ? specifier.imported.name
          : specifier.imported.value;
      const owner = names.get(imported);
      return (
        owner !== undefined &&
        modulesNamed(
          context.filename,
          declaration.source.value,
          context.cwd
        ).has(owner)
      );
    };

    /**
     * Whether a callee is `registeredWords`, or the door's `workerTurn`, `theirTurn`,
     * `sessionWords` or `personWords`, imported by any name from its own module.
     */
    const isRegisteredWords = (callee: ESTree.Node) =>
      importedAs(callee, registeredCalls);

    /** Whether a value is `undefined`, a send of no turn: a message with no words. */
    const isNoTurn = (node: ESTree.Node) => {
      if (node.type !== "Identifier" || node.name !== "undefined") return false;
      // The global itself, never a name of this file's that shadows it.
      return (resolve(node)?.defs.length ?? 0) === 0;
    };

    /** How a message reads, followed through consts, conditions, awaits and text parts. */
    const messageOf = (node: ESTree.Node, depth = 0): Message => {
      const value = unwrapped(node);
      if (depth > 6) return "unread";
      if (isStringLiteral(value)) {
        return wordy.test(value.value) ? "words" : "none";
      }
      switch (value.type) {
        case "TemplateLiteral":
          if (
            value.quasis.some((quasi) =>
              wordy.test(quasi.value.cooked ?? quasi.value.raw)
            )
          ) {
            return "words";
          }
          return value.expressions.length === 0
            ? "none"
            : reader.slot(value) === "words"
              ? "words"
              : "unread";
        case "CallExpression":
          if (isRegisteredWords(unwrapped(value.callee))) return "registered";
          return reader.slot(value) === "words" ? "words" : "unread";
        case "ConditionalExpression":
          return worstOf([
            messageOf(value.consequent, depth + 1),
            messageOf(value.alternate, depth + 1),
          ]);
        case "LogicalExpression":
          return worstOf([
            messageOf(value.left, depth + 1),
            messageOf(value.right, depth + 1),
          ]);
        case "AwaitExpression":
          return messageOf(value.argument, depth + 1);
        case "ArrayExpression":
          // A message of parts: each text part's words read as a message's; a file is data.
          return worstOf(
            value.elements.map((element) => {
              if (element === null) return "none";
              if (element.type === "SpreadElement") return "unread";
              const part = reader.holder(element);
              if (part?.type !== "ObjectExpression") return "unread";
              let kind: string | undefined;
              let words: ESTree.Node | undefined;
              for (const property of part.properties) {
                if (property.type === "SpreadElement") return "unread";
                const key = keyName(property);
                if (key === undefined) return "unread";
                if (key === "type") {
                  kind = isStringLiteral(property.value)
                    ? property.value.value
                    : undefined;
                }
                if (key === "text") words = property.value;
              }
              if (kind === "file" && words === undefined) return "none";
              if (kind !== "text" || words === undefined) return "unread";
              return messageOf(words, depth + 1);
            })
          );
        case "Identifier": {
          if (isNoTurn(value)) return "none";
          const held = constOf(value);
          if (held !== undefined) return messageOf(held, depth + 1);
          return reader.slot(value) === "words" ? "words" : "unread";
        }
        default:
          return reader.slot(value) === "words" ? "words" : "unread";
      }
    };

    /** Whether a value stands for a call that hands back a session's handle. */
    const isHandle = (node: ESTree.Node, depth = 0): boolean => {
      const value = unwrapped(node);
      if (value.type === "AwaitExpression") {
        return isHandle(value.argument, depth);
      }
      if (value.type === "CallExpression") {
        const callee = unwrapped(value.callee);
        const name =
          callee.type === "Identifier" ? callee.name : memberName(callee);
        return name !== undefined && handleCalls.has(name);
      }
      if (value.type !== "Identifier" || depth > 4) return false;
      const held = constOf(value);
      return held !== undefined && isHandle(held, depth + 1);
    };

    /** Whether a send's options are a session's: an object here with a key only those take. */
    const takesSessionOptions = (node: ESTree.Node | undefined) => {
      if (node === undefined || node.type === "SpreadElement") return false;
      const options = reader.holder(node);
      return (
        options?.type === "ObjectExpression" &&
        options.properties.some(
          (property) =>
            property.type === "Property" &&
            sessionOptions.has(keyName(property) ?? "")
        )
      );
    };

    /** The door's sender a call is to, by its imported name, if it is one. */
    const doorSenderOf = (callee: ESTree.Node) => {
      for (const [name, sender] of doorSenders) {
        if (importedAs(callee, new Map([[name, sender.module]]))) {
          return sender;
        }
      }
      return undefined;
    };

    /**
     * The words a door sender's message carries: the message itself, or, for one that is an
     * object, the value at its words' key, written in place; undefined where they cannot be read.
     */
    const wordsIn = (message: ESTree.Node, key: string | undefined) => {
      if (key === undefined) return message;
      const held = reader.holder(message);
      if (held?.type !== "ObjectExpression") return undefined;
      for (const property of held.properties) {
        if (property.type === "SpreadElement") return undefined;
        if (keyName(property) === key) return property.value;
      }
      return undefined;
    };

    /**
     * Where this call's message to a running session stands: the door's senders' turn, or the
     * first argument of a `send` of a session's handle or options, or of a `continue`.
     */
    const messageAt = (
      node: ESTree.CallExpression
    ): { readonly at: number; readonly words?: string } | undefined => {
      const callee = unwrapped(node.callee);
      const door = doorSenderOf(callee);
      if (door !== undefined) return door;
      if (callee.type !== "MemberExpression") return undefined;
      const name = memberName(callee);
      if (name === "continue") return { at: 0 };
      if (name !== "send") return undefined;
      return isHandle(callee.object) || takesSessionOptions(node.arguments[1])
        ? { at: 0 }
        : undefined;
    };

    /** Whether the list names this message for this file, as many times as it stands. */
    const listed = (node: ESTree.Node) => {
      const words = text(node);
      const allowed = (sessionMessagesLeftIn(relative)?.words ?? []).filter(
        (each) => each === words
      ).length;
      const count = (used.get(words) ?? 0) + 1;
      used.set(words, count);
      return count <= allowed;
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        checked = file.ships && !doorFiles.has(file.relative);
        relative = file.relative;
        used = new Map();
      },
      CallExpression(node) {
        if (!checked) return;
        const place = messageAt(node);
        if (place === undefined) return;
        const message = node.arguments[place.at];
        if (message === undefined) return;
        if (message.type === "SpreadElement") {
          context.report({ node: message, messageId: "unreadMessage" });
          return;
        }
        // A message that is an object is read by its words alone, and listed whole.
        const words = wordsIn(message, place.words);
        const reading = words === undefined ? "unread" : messageOf(words);
        if (reading === "words") {
          context.report({ node: message, messageId: "writtenMessage" });
          return;
        }
        if (reading === "unread" && !listed(message)) {
          context.report({ node: message, messageId: "unreadMessage" });
        }
      },
    };
  },
});
