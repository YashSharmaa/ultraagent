import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { tableWriters } from "../owners.ts";
import { isStringLiteral } from "../../shared/literals.ts";
import { modulesNamed, writtenModule } from "../modules.ts";
import { relativeOf, shippingLayers } from "../written.ts";

/** One table `tableWriters` holds: its schema export, its SQL name, its module and its writers. */
interface HeldTable {
  readonly name: string;
  readonly table: string;
  readonly module: string;
  readonly writers: readonly string[];
}

const heldTables: readonly HeldTable[] = Object.entries(tableWriters).map(
  ([name, held]) => ({
    name,
    table: held.table,
    module: held.module,
    writers: held.writers,
  })
);

/** The modules that hand every table out at once: the schema's index and the database's. */
const everyTable: ReadonlySet<string> = new Set(["db", "db/schema"]);

/**
 * The schema's own files and the database's index, which define each table, refer to one another's
 * and hand them all out (`export *`): the plumbing the tables are, which this rule does not read.
 */
const isPlumbing = (relative: string) =>
  relative.startsWith("db/schema/") || relative === "db/index.ts";

/** Drizzle's dialect cores, whose makers declare a table, a schema of tables or a view. */
const drizzleCore = /^drizzle-orm\/[a-z]+-core(?:\/|$)/u;

/** A maker of a table, a schema of tables or a view, as a dialect core exports it. */
const tableMaker = /(?:Table|TableCreator|Schema|View|MaterializedView)$/u;

/** A query builder's methods that read the table they are handed first: from it, or joined to it. */
const readMethods: ReadonlySet<string> = new Set([
  "from",
  "innerJoin",
  "leftJoin",
  "rightJoin",
  "fullJoin",
  "crossJoin",
  "$count",
]);

/** A query builder's methods that write the table they are handed. */
const writeMethods: ReadonlySet<string> = new Set([
  "insert",
  "update",
  "delete",
]);

/** Drizzle's helpers that put a name into SQL as written. */
const sqlNameHelpers: ReadonlySet<string> = new Set(["identifier", "raw"]);

function nameOf(node: ESTree.ModuleExportName) {
  return node.type === "Literal" ? node.value : node.name;
}

function propertyName(node: ESTree.MemberExpression) {
  if (node.computed) return undefined;
  return node.property.type === "Identifier" ? node.property.name : undefined;
}

/** Whether words name this table as a whole name: bare, quoted or under a schema. */
function namesTable(words: string, table: string) {
  return new RegExp(
    `(?<![a-z0-9_])(?:"?[a-z_][a-z0-9_]*"?\\s*\\.\\s*)?"?${table}"?(?![a-z0-9_])`,
    "iu"
  ).test(words);
}

/**
 * Whether words name this table in SQL: after a word that takes a table (FROM, JOIN, INTO, UPDATE,
 * TABLE, TRUNCATE, USING, COPY, ONLY), or in a FROM's list after a comma.
 */
function namesTableInSql(words: string, table: string) {
  const name = `(?:"?[a-z_][a-z0-9_]*"?\\s*\\.\\s*)?"?${table}"?(?![a-z0-9_])`;
  const afterWord = new RegExp(
    `\\b(?:from|join|into|update|table|truncate|using|copy|only)\\s+${name}`,
    "iu"
  );
  const inList = new RegExp(`,\\s*${name}`, "iu");
  return (
    afterWord.test(words) ||
    (inList.test(words) && /\b(?:from|join|update)\b/iu.test(words))
  );
}

/** What one use of a held table's binding does with it. */
function handlingOf(
  identifier: ESTree.Node
): "read" | "written" | "passedOn" | "reexported" {
  const { parent } = identifier;
  if (parent === null) return "passedOn";
  if (parent.type === "TSTypeQuery" || parent.type === "TSQualifiedName") {
    return "read";
  }
  if (parent.type === "ExportSpecifier") return "reexported";
  if (parent.type === "MemberExpression" && parent.object === identifier) {
    // A column, read as itself: never its way back to the table it is a column of.
    let member: ESTree.MemberExpression = parent;
    for (;;) {
      const name = propertyName(member);
      if (name === undefined || name === "table") return "passedOn";
      const holder = member.parent;
      if (!readsMemberOf(holder, member)) return "read";
      member = holder;
    }
  }
  if (
    parent.type === "CallExpression" &&
    parent.arguments[0] === identifier &&
    parent.callee.type === "MemberExpression"
  ) {
    const method = propertyName(parent.callee);
    if (method !== undefined && readMethods.has(method)) return "read";
    if (method !== undefined && writeMethods.has(method)) return "written";
    return "passedOn";
  }
  if (parent.type === "TemplateLiteral") {
    const at = parent.expressions.findIndex((one) => one === identifier);
    const quasi = parent.quasis[at];
    const before = quasi?.value.cooked ?? quasi?.value.raw ?? "";
    const reads =
      /\b(?:from|join)\s*$/iu.test(before) &&
      !/\bdelete\s+from\s*$/iu.test(before);
    return reads ? "read" : "written";
  }
  return "passedOn";
}

/** Whether a node reads a member of another, `holder.x` of `holder`: the next step up a chain. */
function readsMemberOf(
  holder: ESTree.Node | null | undefined,
  member: ESTree.Node
): holder is ESTree.MemberExpression {
  return holder?.type === "MemberExpression" && holder.object === member;
}

/** Whether a string node is a module's name, which no SQL is. */
function isModuleName(node: ESTree.Node) {
  const { parent } = node;
  if (parent === null) return false;
  return (
    ((parent.type === "ImportDeclaration" ||
      parent.type === "ExportNamedDeclaration" ||
      parent.type === "ExportAllDeclaration" ||
      parent.type === "ImportExpression") &&
      "source" in parent &&
      parent.source === node) ||
    parent.type === "TSExternalModuleReference" ||
    parent.type === "TSLiteralType" ||
    parent.type === "ImportSpecifier" ||
    parent.type === "ExportSpecifier"
  );
}

/** Whether a string is put into SQL as written: a name for drizzle's helpers, or built in. */
function putInSql(node: ESTree.Node) {
  const { parent } = node;
  if (parent === null) return false;
  if (
    parent.type === "CallExpression" &&
    parent.arguments.some((argument) => argument === node)
  ) {
    const { callee } = parent;
    const helper =
      callee.type === "MemberExpression"
        ? propertyName(callee)
        : callee.type === "Identifier"
          ? callee.name
          : undefined;
    return helper !== undefined && sqlNameHelpers.has(helper);
  }
  return (
    parent.type === "TemplateLiteral" ||
    (parent.type === "BinaryExpression" && parent.operator === "+")
  );
}

/**
 * The tables that keep words a model reads written only by their stores (the cold check on batch
 * 7b's fixes, Finding B): `ledgerOwners` held the ledger's writers by their names, and any file
 * could write `session_words` by its table (`db.insert(sessionWords)`, c10), so the gate knew the
 * words it vouched for; a job's, an errand's, a chain's or a routine's row written past its store,
 * by `z.custom<RowType>()`, is the same road. In code that ships, outside the files
 * `tableWriters` names for a table, the table's object may only be read: a `.from(...)` or a
 * join's table, a `$count`, a column (`table.digest`, never back to its table from one), a type's
 * `typeof`, or a read's FROM or JOIN in SQL. Handed to insert, update or delete, or to SQL that
 * writes it, is `writtenOutsideOwners`; bound to another name, handed to any other call, returned
 * or put in a value is `passedOn`; re-exported is `reexported`; its schema reached whole (a
 * namespace, `import()`, `export *`, `require`) is `wholeModule`; and a string or a template that
 * names it in SQL, or a name handed to drizzle's `sql.identifier` or `sql.raw`, or put in SQL by
 * a template or a `+`, is `writtenSql`. A table, a schema of tables or a view declared outside the
 * schema (a dialect core's `pgTable`, `pgSchema`, `pgView` and their kin, or the core reached
 * whole) is `tableOutsideSchema`, since a second view of `session_words` or `chain_steps` would
 * write the very rows these lists hold (the convergence cold check on batch 7b, H5; PRG283). The schema's own files and the database's index are the
 * tables themselves, and a test, a script or an eval is not read. What no syntax shows, a name
 * worked out as the code runs (incognito's erasure walks the catalog's), it leaves to the stores'
 * reviews. An error in both configurations.
 */
export const tableWritersRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban writing a table that keeps words a model reads outside the store that owns it.",
    },
    messages: {
      writtenOutsideOwners:
        "{{name}} keeps words a model reads, and only the files tableWriters in tools/oxlint/registry/owners.ts lists for it write it: write it through its store. Here it may only be read: from it, joined to it, or by its columns.",
      passedOn:
        "{{name}} keeps words a model reads and is only read here: from it, joined to it, by its columns, or in a read's FROM. Bound to another name, handed to a call, put in a value or reached through a column, it can be written where nothing reads it.",
      reexported:
        "{{name}} keeps words a model reads, and no file but the schema's own passes it on.",
      wholeModule:
        "This reaches the whole of {{source}}, which holds tables only their stores write (tableWriters in tools/oxlint/registry/owners.ts). Import by name the tables you read.",
      writtenSql:
        "This SQL names {{table}}, which keeps words a model reads: only the files tableWriters in tools/oxlint/registry/owners.ts lists for it name it in SQL. Read it by its table's object instead.",
      tableOutsideSchema:
        "A table is declared in db/schema alone: {{name}} here would make a second view of a table its store alone writes (the ledger, a chain's steps), which no list above can hold (H5). Import the schema's own table instead.",
    },
    schema: [],
  },
  createOnce(context) {
    let relative = "";
    let checked = false;

    /** The tables this file may write, and so is not held to here. */
    const writes = (held: HeldTable) => held.writers.includes(relative);

    /** The held tables a module hands out, as `modulesNamed` keys it: its own, or every one. */
    const tablesOf = (source: string) => {
      const keys = modulesNamed(context.filename, source, context.cwd);
      if ([...keys].some((key) => everyTable.has(key))) return heldTables;
      return heldTables.filter((held) => keys.has(held.module));
    };

    const reachesWhole = (node: ESTree.Node, source: string) => {
      const held = tablesOf(source).filter((one) => !writes(one));
      if (held.length === 0) return;
      context.report({
        node,
        messageId: "wholeModule",
        data: { source },
      });
    };

    const holdBinding = (specifier: ESTree.Node, held: HeldTable) => {
      for (const variable of context.sourceCode.getDeclaredVariables(
        specifier
      )) {
        for (const reference of variable.references) {
          const use = handlingOf(reference.identifier);
          if (use === "read") continue;
          context.report({
            node: reference.identifier,
            messageId:
              use === "written"
                ? "writtenOutsideOwners"
                : use === "reexported"
                  ? "reexported"
                  : "passedOn",
            data: { name: held.name },
          });
        }
      }
    };

    const checkWords = (node: ESTree.Node, words: string, built: boolean) => {
      for (const held of heldTables) {
        if (writes(held)) continue;
        if (
          namesTableInSql(words, held.table) ||
          (built && namesTable(words, held.table))
        ) {
          context.report({
            node,
            messageId: "writtenSql",
            data: { table: held.table },
          });
          return;
        }
      }
    };

    return {
      before() {
        const found = relativeOf(context.filename, context.cwd);
        relative = found?.relative ?? "";
        const root = relative.split("/")[0];
        checked =
          found !== undefined &&
          root !== undefined &&
          shippingLayers.has(root) &&
          !found.test &&
          !isPlumbing(relative);
      },
      ImportDeclaration(node) {
        if (!checked || node.importKind === "type") return;
        // A table, a schema of tables or a view declared outside the schema (H5, PRG283).
        if (drizzleCore.test(node.source.value)) {
          for (const specifier of node.specifiers) {
            if (specifier.type === "ImportNamespaceSpecifier") {
              context.report({
                node: specifier,
                messageId: "tableOutsideSchema",
                data: { name: `the whole of ${node.source.value}` },
              });
              continue;
            }
            if (
              specifier.type !== "ImportSpecifier" ||
              specifier.importKind === "type"
            ) {
              continue;
            }
            const imported = nameOf(specifier.imported);
            if (tableMaker.test(imported)) {
              context.report({
                node: specifier,
                messageId: "tableOutsideSchema",
                data: { name: imported },
              });
            }
          }
        }
        const tables = tablesOf(node.source.value);
        if (tables.length === 0) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            reachesWhole(specifier, node.source.value);
            continue;
          }
          if (specifier.type !== "ImportSpecifier") continue;
          if (specifier.importKind === "type") continue;
          const imported = nameOf(specifier.imported);
          const held = tables.find((one) => one.name === imported);
          if (held === undefined || writes(held)) continue;
          holdBinding(specifier, held);
        }
      },
      ExportNamedDeclaration(node) {
        if (!checked || node.exportKind === "type" || node.source === null) {
          return;
        }
        const tables = tablesOf(node.source.value);
        for (const specifier of node.specifiers) {
          if (specifier.exportKind === "type") continue;
          const local = nameOf(specifier.local);
          const held = tables.find((one) => one.name === local);
          if (held === undefined) continue;
          context.report({
            node: specifier,
            messageId: "reexported",
            data: { name: held.name },
          });
        }
      },
      ExportAllDeclaration(node) {
        if (!checked || node.exportKind === "type") return;
        reachesWhole(node, node.source.value);
      },
      ImportExpression(node) {
        if (!checked) return;
        const source = writtenModule(node.source);
        if (source !== undefined && drizzleCore.test(source)) {
          context.report({
            node,
            messageId: "tableOutsideSchema",
            data: { name: `the whole of ${source}` },
          });
        }
        if (source !== undefined) reachesWhole(node, source);
      },
      TSImportEqualsDeclaration(node) {
        if (
          !checked ||
          node.importKind === "type" ||
          node.moduleReference.type !== "TSExternalModuleReference"
        ) {
          return;
        }
        reachesWhole(node, node.moduleReference.expression.value);
      },
      Literal(node) {
        if (!checked || !isStringLiteral(node) || isModuleName(node)) return;
        checkWords(node, node.value, putInSql(node));
      },
      TemplateLiteral(node) {
        if (!checked) return;
        // Each run of its own words, and all of them as one where nothing is put between.
        const words = node.quasis.map(
          (quasi) => quasi.value.cooked ?? quasi.value.raw
        );
        checkWords(node, words.join(" "), false);
      },
    };
  },
});
