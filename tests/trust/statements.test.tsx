/**
 * Public words held to the code (the guards round, GDC3; the fresh-eyes audit's class 1). Every
 * public sentence (`tests/trust/statement-sources.ts`) has an entry in
 * `tests/trust/statement-map.ts`: the code fact it rests on and the test that holds it, or why it
 * is no fact about the code, or the known issue that says it is not held yet. A new sentence
 * cannot ship unheld, and a changed fact fails every sentence that rests on it, by key.
 *
 * Also: the landing site's cards never say they buy or check out (F03 is open), and the trust
 * page as a person is served it carries the copy's sentences.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { siteCopy } from "@config/copy";
import controlPlane from "@config/control-plane";
import { publicStatement } from "@core/compliance/public-record";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { TrustStatement } from "@web/components/trust/statement";
import {
  type CodeFact,
  type FactId,
  facts,
  labelRule,
  portSeesUnheld,
  type StatementEntry,
  statementMap,
} from "./statement-map";
import { entityWords } from "./entity-words";
import { publicStatements } from "./statement-sources";

const statements = publicStatements();
/** The list beside this test (`unheld-named.json`), where every unheld sentence is named as open. */
const namedInOurIssues = new Set(
  z
    .object({ named: z.array(z.string()) })
    .parse(
      JSON.parse(
        readFileSync(new URL("unheld-named.json", import.meta.url), "utf8")
      )
    ).named
);

const mapped = new Map<string, StatementEntry>(Object.entries(statementMap));

/** A sentence's entry, or a label, which the map leaves to `labelRule`. */
type Classified = StatementEntry | { readonly label: true };

/** What a key is, from the map, a label's form, or the two groups named whole. */
function entryOf(key: string, text: string): Classified | undefined {
  const entry = mapped.get(key);
  if (entry !== undefined) return entry;
  if (/^ports\.[^.]+\.sees$/u.test(key)) return { unheld: portSeesUnheld };
  if (labelRule.key.test(key) && labelRule.fits(text)) return { label: true };
  return undefined;
}

const factIdsOf = (entry: Classified | undefined): readonly FactId[] =>
  entry !== undefined && "fact" in entry ? entry.fact : [];

const factIds = Object.keys(facts).filter((id): id is FactId => id in facts);

describe("every public sentence", () => {
  it("has an entry in the map: its fact and test, or why it is none, or its known issue", () => {
    const unheld = [...statements]
      .filter(([key, text]) => entryOf(key, text) === undefined)
      .map(
        ([key, text]) =>
          `${key} ("${text.slice(0, 80)}") has no entry in tests/trust/statement-map.ts: name the code fact it rests on and the test that holds it`
      );
    expect(unheld).toEqual([]);
    // So the walk cannot quietly find nothing.
    expect(statements.size).toBeGreaterThan(400);
  });

  it("is read again against its fact whenever its words change (GDV5)", async () => {
    // A changed or added sentence under any key shows here, in its words, for a person to read
    // against the fact its entry names before the file is updated (vitest -u).
    const listed = [...statements]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([key, text]) => `${key}\t${text}`)
      .join("\n");
    await expect(`${listed}\n`).toMatchFileSnapshot("./public-statements.txt");
  });

  it("names no company or entity, and waits on none, in any public sentence (PP)", () => {
    // The founder, 2026-11-19: name no company. A vendor's own legal entity is a column of the
    // sub-processors table, not ours.
    expect(
      [...statements]
        .filter(
          ([key, text]) =>
            entityWords(text).length > 0 &&
            !/^trust\.sections\.subprocessors\.columns\.\d+$/u.test(key)
        )
        .map(([key, text]) => `${key}: ${entityWords(text).join(", ")}`)
    ).toEqual([]);
  });

  it("finds a company named in other words than the old bracket's, and passes the generic word (cold 1)", () => {
    // The two the cold verifier planted, which the old list of five phrases let through.
    expect(
      entityWords(
        "[The company that runs this and its registered address: TBC.]"
      )
    ).not.toEqual([]);
    expect(
      entityWords("<Name> Pty Ltd, ABN 12 345 678 901, 1 Example St")
    ).not.toEqual([]);
    for (const named of [
      "Acme Inc.",
      "Example Holdings LLC",
      "Legal name: to be confirmed",
      "[Our company and where it is incorporated: TBD.]",
      "The business is not yet formed.",
    ])
      expect({ named, found: entityWords(named).length > 0 }).toEqual({
        named,
        found: true,
      });
    for (const generic of [
      "The companies this deployment can send your data to.",
      "These run inside this deployment itself and send what they handle to no other company.",
      "Company",
      "Anything in brackets is still to be decided.",
      "The contacts, companies and deals it looks up for you.",
    ])
      expect({ generic, found: entityWords(generic) }).toEqual({
        generic,
        found: [],
      });
  });

  it("carries no gap in square brackets and calls nothing a draft, in any public sentence (R10)", () => {
    // Both founders, 2026-11-20: the policies read as finished, so nothing public is left open in
    // brackets, and no page says it is a draft, not in force, or waiting on a lawyer.
    expect(
      [...statements]
        .filter(
          ([, text]) =>
            /\[[^\]]*\]/u.test(text) ||
            /working draft|\(draft\)|\b(?:is|are) (?:a )?drafts?\b|not in force|\ba lawyer\b|lawyer has|for a lawyer|not written yet/iu.test(
              text
            )
        )
        .map(([key, text]) => `${key}: ${text.slice(0, 80)}`)
    ).toEqual([]);
  });

  it("promises no time it cannot keep and claims no legal basis, on the policy pages (R10)", () => {
    // The founders' rulings: no "soon" (no code knows when), and no legal position the pages
    // cannot stand behind, such as a legal basis by region.
    expect(
      [...statements]
        .filter(
          ([key, text]) =>
            key.startsWith("policies.") &&
            /\bsoon\b|legal basis|lawful basis|governing law|indemn|liabilit|warrant/iu.test(
              text
            )
        )
        .map(([key, text]) => `${key}: ${text.slice(0, 80)}`)
    ).toEqual([]);
  });

  it("rests every sentence that says it is invite only on the inviteOnly fact (cold 4)", () => {
    expect(
      [...statements]
        .filter(([key, text]) => {
          const entry = entryOf(key, text);
          return (
            /invite[- ]only/iu.test(text) &&
            entry !== undefined &&
            "fact" in entry &&
            !entry.fact.includes("inviteOnly")
          );
        })
        .map(([key]) => key)
    ).toEqual([]);
  });

  it("names no sentence that is not there any more", () => {
    expect(
      Object.keys(statementMap).filter((key) => !statements.has(key))
    ).toEqual([]);
  });

  it("names each sentence held by nothing in the list of open issues beside it", () => {
    const keys = [...statements]
      .filter(([key, text]) => {
        const entry = entryOf(key, text);
        return (
          entry !== undefined &&
          ("unheld" in entry ||
            ("unheldPart" in entry && entry.unheldPart !== undefined))
        );
      })
      .map(([key]) => key.replace(/^ports\.[^.]+\.sees$/u, "ports.*.sees"));
    const notListed = [...new Set(keys)].filter(
      (key) => !namedInOurIssues.has(key)
    );
    expect(notListed).toEqual([]);
  });
});

/**
 * The files that put the public pages together: each words of its own would be a sentence the
 * walk never reads, so they hold none (decision GDV5). The trust pages and their component, the
 * landing site's builder, the portal and the web account page.
 */
const pageBuilders = [
  ...["app/trust", "web/components/trust"].flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter(
        (file) => /\.tsx?$/u.test(file) && !/(?:^|\/)_?tests?\//u.test(file)
      )
      .map((file) => `${dir}/${file}`)
  ),
  "scripts/build-site.ts",
  "app/_portal/page.ts",
  "agent/lib/account/pages.ts",
  // The web's places (WD1 to WD7): People and Invites, and the dock and the menu they carry.
  "agent/lib/account/places.ts",
  "core/brand/dock.ts",
];

/** A run of words that reads as a sentence: a capital word, three more words, and its stop. */
const sentenceRun = /\b[A-Z][a-z']+(?:\s+[A-Za-z'’,-]+){3,}[^<]*?[.!?]/u;

/** Words a page builder writes itself, outside the copy: JSX text, or a sentence in a string. */
function wordsWrittenIn(file: string, text: string) {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const found: string[] = [];
  const at = (node: ts.Node) =>
    `${file}:${String(source.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`;
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node) && /[A-Za-z]{2,}/u.test(node.text)) {
      found.push(
        `${at(node)} writes "${node.text.trim().slice(0, 60)}" itself`
      );
    }
    const piece =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
        ? node.text
        : undefined;
    const said =
      piece === undefined
        ? undefined
        : sentenceRun.exec(
            piece.replace(/<[^>]*>/gu, " ").replace(/class="[^"]*"/gu, " ")
          )?.[0];
    if (said !== undefined) {
      found.push(`${at(node)} writes "${said.slice(0, 60)}" itself`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("the files that build the public pages", () => {
  it("write no words of their own: every sentence comes from the copy the map reads", () => {
    expect(pageBuilders.length).toBeGreaterThan(8);
    expect(
      pageBuilders.flatMap((file) =>
        wordsWrittenIn(file, readFileSync(file, "utf8"))
      )
    ).toEqual([]);
  });

  it("catch a sentence written straight into one, as JSX or as a string", () => {
    expect(
      wordsWrittenIn(
        "web/components/trust/statement.tsx",
        'export const A = () => <p className="x">We delete every message you send within an hour.</p>;\nconst b = "Nothing you send is ever kept.";\nconst c = "type-supporting-body flex gap-x-4";'
      )
    ).toEqual([
      'web/components/trust/statement.tsx:1 writes "We delete every message you send within an hour." itself',
      'web/components/trust/statement.tsx:2 writes "Nothing you send is ever kept." itself',
    ]);
  });
});

describe("every code fact a sentence rests on", () => {
  /** The keys resting on a fact, for a failure to name them. */
  const restingOn = (id: FactId) =>
    [...statements]
      .filter(([key, text]) => factIdsOf(entryOf(key, text)).includes(id))
      .map(([key]) => key);

  it("is held by a check or by a test that runs the code", () => {
    expect(
      factIds.filter((id) => {
        const fact: CodeFact = facts[id];
        return fact.check === undefined && (fact.heldBy ?? []).length === 0;
      })
    ).toEqual([]);
  });

  it.each(factIds)("%s still holds in the code", (id) => {
    const fact: CodeFact = facts[id];
    const changed = fact.check?.();
    expect(
      changed === undefined
        ? undefined
        : `${changed}. These sentences rest on "${fact.fact}" (${fact.rests}): ${restingOn(id).join(", ")}`
    ).toBeUndefined();
  });

  it("cites only tests that exist, by their exact names", () => {
    const missing = factIds
      .flatMap((id) => {
        const fact: CodeFact = facts[id];
        return (fact.heldBy ?? []).map((reference) => ({ id, reference }));
      })
      .filter(({ reference }) => {
        const [file, name] = reference.split(" › ");
        if (file === undefined || name === undefined || !existsSync(file)) {
          return true;
        }
        const source = readFileSync(file, "utf8");
        return ![`"${name}"`, `'${name}'`, `\`${name}\``].some((quoted) =>
          source.includes(quoted)
        );
      })
      .map(({ id, reference }) => `${id}: ${reference}`);
    expect(missing).toEqual([]);
  });

  it("is cited by at least one sentence", () => {
    expect(factIds.filter((id) => restingOn(id).length === 0)).toEqual([]);
  });
});

describe("every public sentence about the waitlist's email (CBT20)", () => {
  /** A privacy item's text reads with its label: "An email left on the waitlist:" names it. */
  const withLabel = (key: string, text: string) =>
    `${statements.get(key.replace(/\.text$/u, ".label")) ?? ""} ${text}`;
  const aboutTheEmail = [...statements]
    .filter(([key, text]) => {
      const entry = entryOf(key, text);
      if (entry === undefined || "label" in entry) return false;
      // The email field's own lines name it by their key: its hint says "it", not "email".
      const words = `${key} ${withLabel(key, text)}`;
      return (
        /email/iu.test(words) &&
        (/^copy\.waitlistPage\.|^retention\.waitlist\./u.test(key) ||
          /\bwaitlist\b/iu.test(words))
      );
    })
    .map(([key]) => key);

  it("is walked: the page's own lines, the privacy policy's and the schedule's row", () => {
    expect(aboutTheEmail).toEqual(
      expect.arrayContaining([
        "copy.waitlistPage.body.4",
        "copy.waitlistPage.emailHint",
        "policies.privacy.sections.1.items.8.text",
        "policies.privacy.sections.5.items.13.text",
        "retention.waitlist.kept",
      ])
    );
  });

  it("rests on the email's own fact, which the tests of what keeps and deletes it hold", () => {
    expect(
      aboutTheEmail.filter((key) => {
        // A sentence about the landing site's list of a name and an email rests on that list's
        // own fact instead (JWL13).
        const ids = factIdsOf(entryOf(key, statements.get(key) ?? ""));
        return (
          !ids.includes("waitlistEmailOnce") &&
          !ids.includes("waitlistLeadKeeps")
        );
      })
    ).toEqual([]);
    const held = facts.waitlistEmailOnce.heldBy;
    for (const proof of [
      "db/tests/closed-beta.test.ts › keeps the first email when the number joins again with another: the address is bound when the entry is made (OBR5)",
      "db/tests/closed-beta.test.ts › is gone in the transaction that gives the place, even if nothing runs after it (CBT20)",
      "db/tests/closed-beta.test.ts › keeps no email a later join brings, while the place it was for is open or once it is gone (OBR5)",
      "db/tests/closed-beta.test.ts › goes with the row when the number is taken off the list",
      "scripts/ctl/tests/closed-beta.test.ts › gives the place by reference, shows the address by its first letter and domain alone, marked unproven, sends nothing, and deletes it (CBT20, OBR6)",
      "scripts/ctl/tests/closed-beta.test.ts › never takes a stranger's email typed later with someone's number: the address is bound when the entry is made (OBR5)",
    ]) {
      expect(held).toContain(proof);
    }
  });
});

describe("the landing site's cards", () => {
  // F03 is open: nothing is bought or checked out for anyone yet, so no card may show it.
  const buys =
    /\b(?:buy|buys|bought|buying|purchas\w*|check(?:s|ed|ing)?[ -]?out|ordered|ordering|order (?:it|them|placed)|placed (?:the|your|an?) order|(?:your|the) order (?:is|has)|paid|pay(?:s|ing)? for|card charged|charged (?:your|the|it)|grabbed|got (?:them|it) for you|on (?:its|their) way|arriving|shipped|delivered)\b/iu;

  it("never say they buy or check out", () => {
    const said = siteCopy.moments.flatMap((moment) =>
      [moment.ask, moment.reply].filter((line) => buys.test(line))
    );
    expect(said).toEqual([]);
    expect(siteCopy.moments.length).toBeGreaterThan(3);
  });

  it("catch a card that does, as the test is written", () => {
    expect(
      [
        "Bought them at the lower price.",
        "Checked out, arriving Friday.",
        "Done. Checkout complete.",
        "Ordered. It's on its way.",
        // The cold verifier's four, which the first list let through (GDV5).
        "Placed the order. Arriving Friday.",
        "Your order is on its way.",
        "Done, charged your card.",
        "Grabbed them for you",
      ].filter((line) => !buys.test(line))
    ).toEqual([]);
    expect(buys.test("Found them 18% lower at two shops.")).toBe(false);
  });
});

describe("the trust page as it is served", () => {
  const declarations = adapterRegistry.map((definition) => definition.handling);
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [],
  });
  const statement = publicStatement({
    plane: effective.plane,
    policyVersion: effective.version,
    catalog: buildAdapterCatalog(adapterRegistry),
    now: Date.parse("2026-11-18T12:00:00Z"),
    production: true,
    envFor: (adapter) =>
      Object.fromEntries(adapter.requiredEnv.map((name) => [name, "a-key"])),
  });
  const served = renderToStaticMarkup(<TrustStatement statement={statement} />)
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll(/\s+/gu, " ");
  const name = controlPlane.product.name;

  /**
   * The sentences the shipped file always shows, filled with the name: each section's own words,
   * which no state of the plane takes off the page.
   */
  const alwaysShown = new Set([
    "trust.intro.0",
    "trust.intro.1",
    "trust.sections.vendors.intro",
    "trust.sections.own.intro",
    "trust.sections.locations.intro",
    "trust.sections.keeps.intro",
    "trust.sections.exceptions.intro",
    "trust.sections.retention.intro",
    "trust.sections.disclosure.intro",
    "trust.sections.injections.body",
    "trust.sections.subprocessors.intro",
    "trust.sections.policies.intro",
    "trust.sections.google.statement",
    "trust.sections.google.practices.0",
    "trust.sections.google.practices.1",
    "trust.sections.google.practices.2",
    "trust.sections.google.practices.4",
    "trust.sections.google.practices.5",
    "trust.sections.google.practices.6",
  ]);

  it("carries each sentence of the copy that every state shows, word for word", () => {
    const absent = [...alwaysShown].filter((key) => {
      const text = (statements.get(key) ?? "").replaceAll("{{name}}", name);
      return text === "" || !served.includes(text);
    });
    expect(absent).toEqual([]);
  });

  it("carries one of the two Google read lines, as the running stack decides", () => {
    const plain = statements.get("trust.sections.google.readsGoTo") ?? "";
    const withQuick = (
      statements.get("trust.sections.google.readsGoToWithQuick") ?? ""
    ).split("{{vendors}}");
    expect(
      served.includes(plain) ||
        withQuick.every((piece) => served.includes(piece))
    ).toBe(true);
  });
});
