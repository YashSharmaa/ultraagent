/**
 * Speculation only reads (the speed design's section 6; decisions SXS2-S1-1 and SXS2-S1-6). Every
 * kind is a tools-table row that reads, on the port its row names, and none is mail, a read that
 * asks every time or a read that acts; a call written as a read ahead reads only at its own kind's
 * method; every entry of the gate that takes a call's control refuses a read ahead before it does
 * anything else, unless the gated port names that very method; and only the reads a kind names
 * name one. Since every port's call goes through the gate, that holds a read ahead to its one read
 * on every method of every port, whoever hands its control on; `compose/tests/held-reads.test.ts`
 * shows it refused on a send, a mailbox and a calendar change, a thread read, another connection's
 * read, a sign-in's renewal and every other entry of the gate, with no vendor reached and no row
 * written. Each source check here also names what it is planted with.
 *
 * The code that starts reads ahead imports only what this lists, by module and name. Two of those
 * values reach much further than a read: the composition reaches every port, door and ledger, and
 * the database every table. So their uses are listed too: the composition for the market's gated
 * stack, the plane, the meter's two reads and the drop alone; the database only as what is handed
 * to the read of a person's chats. The gated stack itself still reaches every port, sends included:
 * what keeps a read ahead there to reads is the gate, not these lists. Read from the source with
 * the TypeScript parser.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { speculation } from "@config/settings";
import { ownEntry, toolEntryOf } from "@core/control-plane/decide";
import type { PortId } from "@core/control-plane/types";
import {
  readAheadAt,
  readAheadWork,
  speculationKindNames,
  speculationKinds,
} from "@core/speed/speculation/kinds";

/** Reads the tools table calls reads that ask every time or do more than read (G7V1). */
const neverAhead = new Set([
  "gmail-read-code",
  "hold_tickets",
  "run_browser",
  "share_live_view",
  "send_page_photo",
]);

/** A call written as a read ahead of one kind, started by one trigger. */
function ahead(kind: string, trigger = "triage") {
  return {
    traceId: "a".repeat(32),
    work: readAheadWork,
    ahead: { kind, trigger },
  };
}

describe("the kinds", () => {
  it("are each a read of the tools table, on its own port, and none of them mail", () => {
    expect(Object.keys(speculationKinds).toSorted()).toEqual(
      [...speculationKindNames].toSorted()
    );
    expect(
      speculationKindNames.map((kind) => {
        // Read as any row of the list may be, so a mail kind added later is seen to be one.
        const row: { readonly tool: string; readonly port: PortId } =
          speculationKinds[kind];
        const entry = toolEntryOf(controlPlane, row.tool);
        return {
          kind,
          effectClass: entry?.effectClass,
          onItsPort: entry?.port === row.port,
          asksOrActs: neverAhead.has(row.tool),
          mail: row.port === "mail",
          switched: Object.hasOwn(speculation.kinds, kind),
        };
      })
    ).toEqual(
      speculationKindNames.map((kind) => ({
        kind,
        effectClass: "read",
        onItsPort: true,
        asksOrActs: false,
        mail: false,
        switched: true,
      }))
    );
  });

  it("let a call read ahead only at its own kind's method, with a trigger on the list", () => {
    expect(readAheadAt(undefined, "search", "search")).toEqual({ is: "own" });
    expect(
      readAheadAt({ traceId: "a".repeat(32) }, "calendar", "listEvents")
    ).toEqual({ is: "own" });
    expect(readAheadAt(ahead("public_lookup"), "search", "search")).toEqual({
      is: "ahead",
      kind: "public_lookup",
      trigger: "triage",
    });
    expect(
      readAheadAt(ahead("calendar_free", "offer"), "calendar", "freeBusy")
    ).toEqual({ is: "ahead", kind: "calendar_free", trigger: "offer" });
    for (const [trace, port, method] of [
      // A kind at another method of the same port, or another port.
      [ahead("calendar_day"), "calendar", "freeBusy"],
      [ahead("calendar_day"), "mail", "search"],
      [ahead("public_lookup"), "calendar", "listEvents"],
      // No kind, a kind off the list, a trigger off the list, or nothing said at all.
      [ahead("mail_recent"), "mail", "search"],
      [ahead("public_lookup", "hunch"), "search", "search"],
      [{ traceId: "a".repeat(32), work: readAheadWork }, "search", "search"],
    ] as const) {
      expect(readAheadAt(trace, port, method)).toEqual({ is: "refused" });
    }
  });
});

/**
 * What `agent/lib/speculation/` may import, by module and by name: what reads, what counts, and
 * nothing else. A module or a name not listed fails, so a send or a write cannot come in quietly.
 */
const mayImport = {
  "@compose/production": ["productionComposition"],
  "@config/settings": ["speculation"],
  "@core/control-plane/decide": ["featureOnIn", "ownEntry"],
  "@core/control-plane/types": "types",
  "@core/ports/calendar": "types",
  "@core/ports/common": [
    "ApprovalRequiredError",
    "EmptyChainError",
    "PortDeniedError",
    "PortError",
  ],
  "@core/ports/search": "types",
  "@core/ports/weather": "types",
  "@core/speed/speculation/caps": ["speculationCappedBy"],
  "@core/speed/speculation/counts": "types",
  "@core/speed/speculation/holds": ["speculationHeldBy"],
  "@core/speed/speculation/kinds": [
    "readAheadRefused",
    "readAheadRenewal",
    "readAheadWork",
    "speculationKinds",
  ],
  "@core/telemetry/spend": ["spendWindowStart"],
  // The grant's own reader, which says nothing in the chat and, for a read ahead, renews no sign-in
  // and writes nothing (SXS2-S1-6): one due for renewal is refused.
  "@agent/lib/google-workspace/client": [
    "connectionWordsOf",
    "onGoogleAccount",
  ],
  "@agent/lib/messaging/subject": ["subjectHash"],
  "@agent/lib/messaging/trace": ["logFailure", "traceMetric"],
  "@db": ["db"],
  "@db/services/channel-links": ["identitiesOfAccount"],
} satisfies Readonly<Record<string, readonly string[] | "types">>;

/**
 * Of what that code imports, the two values that reach further than a read, and every use it may
 * make of each: the composition only through these chains of names, and the database only as an
 * argument handed to these reads. A use not listed fails, an alias or a destructuring included.
 */
const reachesFurther: Readonly<
  Record<
    "productionComposition" | "db",
    {
      readonly chains: readonly string[];
      readonly handedTo: readonly string[];
    }
  >
> = {
  productionComposition: {
    chains: [
      "stackFor",
      "source.effective",
      "meter.spendState",
      "meter.aheadMicros",
      "forgetResearchOf",
    ],
    handedTo: [],
  },
  db: { chains: [], handedTo: ["identitiesOfAccount"] },
};

function parsed(path: string) {
  return ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true
  );
}

/**
 * Each use of a value a file imports by this name, as its chain of names (`.meter.spendState`), or
 * what it is handed to (`to identitiesOfAccount`), or else the kind of node it stands in.
 */
function usesOf(source: ts.SourceFile, name: string) {
  const uses: string[] = [];
  const visit = (node: ts.Node) => {
    const { parent } = node;
    if (
      ts.isIdentifier(node) &&
      node.text === name &&
      !ts.isImportSpecifier(parent) &&
      !(ts.isPropertyAccessExpression(parent) && parent.name === node) &&
      !(ts.isPropertyAssignment(parent) && parent.name === node)
    ) {
      const chain: string[] = [];
      let top: ts.Node = node;
      while (
        ts.isPropertyAccessExpression(top.parent) &&
        top.parent.expression === top
      ) {
        chain.push(top.parent.name.text);
        top = top.parent;
      }
      if (chain.length > 0) {
        uses.push(`.${chain.join(".")}`);
      } else if (
        ts.isCallExpression(parent) &&
        parent.arguments.some((argument) => argument === node)
      ) {
        uses.push(`to ${parent.expression.getText(source)}`);
      } else {
        uses.push(ts.SyntaxKind[parent.kind]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return uses;
}

function importsOf(path: string) {
  const source = parsed(path);
  return source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement)) return [];
    if (!ts.isStringLiteral(statement.moduleSpecifier)) return [];
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    const names =
      bindings && ts.isNamedImports(bindings)
        ? bindings.elements.map(
            (element) => (element.propertyName ?? element.name).text
          )
        : [];
    return [
      {
        module: statement.moduleSpecifier.text,
        typeOnly: clause?.phaseModifier === ts.SyntaxKind.TypeKeyword,
        names,
      },
    ];
  });
}

describe("the code that starts reads ahead", () => {
  it("imports only what reads and counts, by name", () => {
    const folder = "agent/lib/speculation";
    const sources = readdirSync(folder).filter((name) => name.endsWith(".ts"));
    expect(sources).toEqual(expect.arrayContaining(["drop.ts", "run.ts"]));
    const unlisted = sources.flatMap((name) =>
      importsOf(join(folder, name)).flatMap(({ module, typeOnly, names }) => {
        const allowed = ownEntry(mayImport, module);
        if (allowed === undefined) return [`${name} imports ${module}`];
        if (typeOnly) return [];
        if (allowed === "types") {
          return [`${name} imports values from ${module}`];
        }
        return names
          .filter((imported) => !allowed.includes(imported))
          .map((imported) => `${name} imports ${imported} from ${module}`);
      })
    );
    expect(unlisted).toEqual([]);
  });

  it("uses the composition and the database only as listed", () => {
    const folder = "agent/lib/speculation";
    const sources = readdirSync(folder).filter((name) => name.endsWith(".ts"));
    const uses = sources.flatMap((file) => {
      const source = parsed(join(folder, file));
      return Object.entries(reachesFurther).flatMap(([value, allowed]) =>
        usesOf(source, value).map((use) => ({ file, value, use, allowed }))
      );
    });
    const unlisted = uses
      .filter(
        ({ use, allowed }) =>
          !allowed.chains.some((chain) => use === `.${chain}`) &&
          !allowed.handedTo.some((read) => use === `to ${read}`)
      )
      .map(({ file, value, use }) => `${file} uses ${value} as ${use}`);
    expect(unlisted).toEqual([]);
    // The check reads what is there: each listed use is one the code makes.
    expect(
      [...new Set(uses.map(({ value, use }) => `${value} ${use}`))].toSorted()
    ).toEqual(
      [
        "db to identitiesOfAccount",
        "productionComposition .forgetResearchOf",
        "productionComposition .meter.aheadMicros",
        "productionComposition .meter.spendState",
        "productionComposition .source.effective",
        "productionComposition .stackFor",
      ].toSorted()
    );
  });

  it("would name a use not listed: a door, an alias, a ledger or a table written", () => {
    const source = ts.createSourceFile(
      "planted.ts",
      [
        'import { productionComposition } from "@compose/production";',
        'import { db } from "@db";',
        'const door = productionComposition.openDoor("telegram");',
        "const { ledger } = productionComposition;",
        "const same = productionComposition;",
        "await db.insert(rows);",
        "await write({ db });",
      ].join("\n"),
      ts.ScriptTarget.Latest,
      true
    );
    expect(usesOf(source, "productionComposition")).toEqual([
      ".openDoor",
      "VariableDeclaration",
      "VariableDeclaration",
    ]);
    expect(usesOf(source, "db")).toEqual([
      ".insert",
      "ShorthandPropertyAssignment",
    ]);
  });
});

/**
 * The gate's entries that take a call's control and do nothing with it but count, after a call it
 * already let through: neither reaches an adapter, decides or writes a row.
 */
const countsOnly = ["noteModelObservation", "noteRouteMoved"];

/** Each public method of the class `PortGate` that takes a `Ctl`, and whether it refuses first. */
function gateEntries(source: ts.SourceFile) {
  const gate = source.statements.find(
    (statement): statement is ts.ClassDeclaration =>
      ts.isClassDeclaration(statement) && statement.name?.text === "PortGate"
  );
  return (gate?.members ?? []).flatMap((member) => {
    if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) {
      return [];
    }
    const takesCtl = member.parameters.some(
      (parameter) =>
        parameter.type !== undefined &&
        ts.isTypeReferenceNode(parameter.type) &&
        parameter.type.typeName.getText(source) === "Ctl"
    );
    if (!takesCtl) return [];
    const [first] = member.body?.statements ?? [];
    const refusesFirst =
      first !== undefined &&
      ts.isExpressionStatement(first) &&
      ts.isCallExpression(first.expression) &&
      first.expression.expression.getText(source) === "this.#refuseReadAhead";
    return [{ name: member.name.text, refusesFirst }];
  });
}

/** The name of the declaration, property or method a node sits in, nearest first. */
function enclosingName(node: ts.Node): string | undefined {
  for (let at = node.parent; !ts.isSourceFile(at); at = at.parent) {
    if (
      (ts.isVariableDeclaration(at) ||
        ts.isPropertyAssignment(at) ||
        ts.isFunctionDeclaration(at) ||
        ts.isMethodDeclaration(at)) &&
      at.name !== undefined &&
      ts.isIdentifier(at.name)
    ) {
      return at.name.text;
    }
  }
  return undefined;
}

/** Where a file's code names a method to the gate for a read ahead: `<file> <where>` each. */
function namedReadAheadMethods(source: ts.SourceFile) {
  const named: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "readAheadMethod"
    ) {
      named.push(`${source.fileName} ${enclosingName(node) ?? "?"}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return named;
}

/** Each call of `keptRead` in a file: the port and method it sits in, and the method it names. */
function keptReadCalls(source: ts.SourceFile) {
  const calls: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "keptRead"
    ) {
      const [held] = node.arguments;
      const method =
        held !== undefined && ts.isObjectLiteralExpression(held)
          ? held.properties.find(
              (property): property is ts.PropertyAssignment =>
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name) &&
                property.name.text === "method"
            )?.initializer
          : undefined;
      let property: ts.Node = node.parent;
      while (!ts.isSourceFile(property) && !ts.isPropertyAssignment(property)) {
        property = property.parent;
      }
      const port = enclosingName(property) ?? "?";
      const name =
        ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)
          ? property.name.text
          : "?";
      const reads =
        method !== undefined && ts.isStringLiteral(method) ? method.text : "?";
      calls.push(`${port}.${name} reads ${reads}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

describe("the gate", () => {
  it("would name an entry that does anything before refusing a read ahead", () => {
    const source = ts.createSourceFile(
      "planted.ts",
      [
        "class PortGate {",
        "  async call(port: PortId, ctl: Ctl) {",
        "    this.#refuseReadAhead(port, ctl);",
        "    return this.#world();",
        "  }",
        "  async newEntry(port: PortId, ctl: Ctl) {",
        "    const world = await this.#world();",
        "    this.#refuseReadAhead(port, ctl);",
        "  }",
        "  async #inside(ctl: Ctl) {}",
        "  featureOn(feature: string) {}",
        "}",
      ].join("\n"),
      ts.ScriptTarget.Latest,
      true
    );
    expect(gateEntries(source)).toEqual([
      { name: "call", refusesFirst: true },
      { name: "newEntry", refusesFirst: false },
    ]);
  });

  it("refuses a read ahead first, at every entry that takes a call's control", () => {
    const entries = gateEntries(parsed("compose/gate.ts"));
    expect(
      entries
        .filter(({ refusesFirst }) => !refusesFirst)
        .map(({ name }) => name)
        .toSorted()
    ).toEqual(countsOnly.toSorted());
    // Every way the gate reaches an adapter, decides or writes for a call is among them.
    expect(entries.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "call",
        "seats",
        "pinned",
        "release",
        "releaseListed",
        "throughOwnClient",
        "everyAdapter",
        "admitModelCall",
        "admitToolCall",
        "available",
        "decide",
      ])
    );
  });

  it("would name a write that names a read's method, and a kept read that names another's", () => {
    const source = ts.createSourceFile(
      "planted.ts",
      [
        "const calendar = {",
        '  createEvent: (request, ctl) => gate.call("calendar", { readAheadMethod: "listEvents" }, ctl, run),',
        '  deleteEvent: (request, ctl) => keptRead({ port: "calendar", method: "listEvents" }, request.access, ctl, run, count),',
        "};",
      ].join("\n"),
      ts.ScriptTarget.Latest,
      true
    );
    expect(namedReadAheadMethods(source)).toEqual(["planted.ts createEvent"]);
    expect(keptReadCalls(source)).toEqual([
      "calendar.deleteEvent reads listEvents",
    ]);
  });

  it("is named a read ahead's method by the reads a kind names alone, so every other call refuses one", () => {
    const sources = readdirSync("compose", {
      recursive: true,
      encoding: "utf8",
    })
      .filter(
        (file) =>
          file.endsWith(".ts") &&
          !file.startsWith("tests/") &&
          !file.includes("/tests/")
      )
      .map((file) => parsed(join("compose", file)));
    expect(sources.length).toBeGreaterThan(50);
    // Only a connection's kept read, the search and the forecast (step S2) name a method to the
    // gate ...
    expect(sources.flatMap(namedReadAheadMethods).toSorted()).toEqual([
      "compose/gated-ports/connectors.ts keptRead",
      "compose/gated-ports/search.ts search",
      "compose/gated-ports/weather.ts forecast",
    ]);
    // ... and the kept read is a connection's only from the reads that name themselves, of which
    // the calendar's are the kinds' (`speculationKinds`) and the mail search is none's.
    expect(
      keptReadCalls(parsed("compose/gated-ports/connectors.ts")).toSorted()
    ).toEqual(
      [
        "mail.search reads search",
        "calendar.listEvents reads listEvents",
        "calendar.freeBusy reads freeBusy",
      ].toSorted()
    );
    expect(
      speculationKindNames.map((kind) => {
        const { port, method } = speculationKinds[kind];
        return `${port}.${method}`;
      })
    ).toEqual([
      "search.search",
      "calendar.listEvents",
      "calendar.freeBusy",
      "weather.forecast",
    ]);
  });
});
