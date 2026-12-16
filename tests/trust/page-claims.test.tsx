/**
 * The ops lane's reading of `/trust` (decision LHG7): `trustPageFindings` in
 * scripts/lib/trust-claims.ts, which `scripts/e2e-ops.ts` runs on its own server's page. A
 * forbidden phrase fails in our own words wherever it stands; in a vendor's sentence it passes only
 * as the words of the code's own declaration, and a sentence saying retention is off passes only
 * where zero retention is held for us with evidence.
 *
 * Every case reads `/trust` as the current code writes it (SXR36): the route's own page, title and
 * layout, rendered by react-dom/server from the statement `/record/statement` answers with
 * (`publicStatement` of the world the composition builds for a server set up as a live host
 * or the ops lane's), sent as JSON and read back through the schema the page reads it with. So the
 * page and the declarations always move together. Until v0.33.19 the cases read a saved copy of an
 * earlier live page against the declarations of whatever tree ran them, and failed once
 * declarations moved. The copy is gone, and the page a server really serves is read with this same
 * check by `pnpm test:e2e-ops`, against that server's own statement.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import {
  publicStatement,
  publicStatementSchema,
} from "@core/compliance/public-record";
import type {
  PublicStatement,
  VendorLine,
} from "@core/compliance/public-record";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import type { DataHandling, JsonValue } from "@core/control-plane/types";
import TrustLayout from "@app/trust/layout";
import TrustPage, { metadata } from "@app/trust/(overview)/page";
import {
  forbiddenClaims,
  trustPageFindings,
} from "../../scripts/lib/trust-claims";
import type { TrustFinding } from "../../scripts/lib/trust-claims";
import { localOverrides } from "../../scripts/telegram/local-run";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

// The page asks the agent's server for its statement (`readPublicStatement`); here that server's
// answer is the statement each case writes the page from.
const record = vi.hoisted(() => vi.fn<() => Promise<PublicStatement>>());
vi.mock("@app/_lib/agent-record", () => ({ readPublicStatement: record }));

/** A day inside every recorded account check's 90 days: the latest was made on 2026-11-17. */
const writtenAt = Date.parse("2026-11-27T12:00:00Z");
const declarations = adapterRegistry.map(({ handling }) => handling);

/** The markets at `internal`, as the single host serves them (deploy/au-host/derive.ts). */
const foundersMarkets = Object.fromEntries(
  Object.entries(
    jsonObjectSchema.parse(JSON.parse(localOverrides(controlPlane)))
  ).filter(([path]) => /^markets\.[^.]+\.status$/u.test(path))
);

/** Every key a vendor needs, as a live host holds them. */
const everyKey: ReadonlySet<string> = new Set(
  adapterRegistry.flatMap(({ requiredEnv }) => requiredEnv)
);

/** The keys the ops lane's own server holds (scripts/e2e-ops.ts), with no market open. */
const laneKeys: ReadonlySet<string> = new Set([
  "OPENAI_API_KEY",
  "BRAVE_SEARCH_API_KEY",
  "LINQ_API_KEY",
  "LINQ_WEBHOOK_SECRET",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET_TOKEN",
  "BLOB_LOCAL_DIR",
  "AUDIT_ANCHOR_DIR",
]);

/** A made-up value for a key, shaped as its adapter accepts it (SNC1's voice). */
function madeUpKey(name: string) {
  return name === "ELEVENLABS_VOICE_ID" || name === "ELEVENLABS_STOCK_VOICES"
    ? "StockVoice0001"
    : "a-key";
}

type Registry = typeof adapterRegistry;

/** A server: what it composes, whether it is one, what the env sets over the file, and its keys. */
interface Server {
  readonly registry?: Registry;
  readonly production: boolean;
  readonly overrides: Readonly<Record<string, JsonValue>>;
  readonly keys: ReadonlySet<string>;
}

/**
 * What `/record/statement` answers on that server: `publicStatement` of the world its composition
 * builds (`productionComposition.world()` on a real one), sent as JSON and read back through the
 * schema the page reads it with (`readPublicStatement`).
 */
async function statementOf(server: Server) {
  const composition = createComposition({
    file: controlPlane,
    registry: server.registry ?? adapterRegistry,
    production: server.production,
    now: () => writtenAt,
    readEnv: (name) => {
      if (name === "CONTROL_PLANE_OVERRIDES") {
        return JSON.stringify(server.overrides);
      }
      return server.keys.has(name) ? madeUpKey(name) : undefined;
    },
  });
  expect((await composition.source.effective()).rejected).toEqual([]);
  const world = await composition.world();
  return publicStatementSchema.parse(
    JSON.parse(JSON.stringify(publicStatement(world)))
  );
}

const foundersHost: Server = {
  production: true,
  overrides: foundersMarkets,
  keys: everyKey,
};
const opsLane: Server = {
  production: false,
  overrides: { "markets.us.overrides.blob": ["local-fs"] },
  keys: laneKeys,
};

/** The page's title, as its metadata gives it. */
const title = z.string().parse(metadata.title);

/**
 * `/trust` as the route writes it from this statement: the title its metadata gives, as Next writes
 * it into the head, then its layout around its page.
 */
async function trustPage(statement: PublicStatement) {
  record.mockResolvedValueOnce(statement);
  const route = await TrustPage();
  return `<title>${inHtml(title)}</title>${renderToStaticMarkup(
    <TrustLayout params={Promise.resolve({})}>{route}</TrustLayout>
  )}`;
}

const production = await statementOf(foundersHost);
const lane = await statementOf(opsLane);
const page = await trustPage(production);

/** Every vendor the code declares, each on a line of its own, as the page would list them. */
function everyVendor(): PublicStatement {
  const vendors = declarations.map((handling): VendorLine => ({
    adapter: handling.adapterId,
    state: "ready",
    markets: [],
    channels: [],
    checks: handling.requiredAttestations.map(({ id, check, expected }) => ({
      check,
      expected,
      at: Object.hasOwn(controlPlane.attestations, id)
        ? (controlPlane.attestations[id]?.at ?? null)
        : null,
    })),
    handling,
  }));
  return { ...production, vendors, ownSystems: [] };
}

/** Words as React writes them into a page. */
function inHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

/** A sentence of our own on the page, from `publicPages.trust.intro`. */
const ownSentence = "Nothing here says a law is met.";

function plantedInOurWords(html: string, words: string) {
  expect(html).toContain(ownSentence);
  return html.replace(ownSentence, `${ownSentence} ${inHtml(words)}`);
}

function handlingOf(id: string) {
  const found = declarations.find(({ adapterId }) => adapterId === id);
  if (found === undefined) throw new Error(`No declaration "${id}".`);
  return found;
}

/** The registry with declarations changed, as a commit to their definition.ts would change them. */
function registryWith(
  change: Readonly<Record<string, (handling: DataHandling) => DataHandling>>
): Registry {
  for (const id of Object.keys(change)) handlingOf(id);
  const adapters: Registry[number][] = [];
  for (const definition of adapterRegistry) {
    const changed = change[definition.handling.adapterId];
    adapters.push(
      changed === undefined
        ? definition
        : { ...definition, handling: changed(definition.handling) }
    );
  }
  return adapters;
}

/**
 * The founders' page written again with one of a vendor's sentences reworded in its declaration,
 * and what the check finds on it, against the statement and declarations it was written from.
 */
async function reworded(
  id: string,
  from: string,
  to: string,
  field: (handling: DataHandling, words: string) => DataHandling
) {
  expect(page).toContain(inHtml(from));
  const registry = registryWith({ [id]: (handling) => field(handling, to) });
  const statement = await statementOf({ ...foundersHost, registry });
  const written = await trustPage(statement);
  expect(written).toContain(inHtml(to));
  return trustPageFindings(
    written,
    statement,
    registry.map(({ handling }) => handling)
  );
}

function withExceptionNote(handling: DataHandling, note: string): DataHandling {
  const [first, ...rest] = handling.namedExceptions;
  if (first === undefined) throw new Error("No named exception to reword.");
  return { ...handling, namedExceptions: [{ ...first, note }, ...rest] };
}

/** Which phrase each finding is about, and whose words, without the words. */
function about(findings: readonly TrustFinding[]) {
  return findings.map(({ claim, adapter }) => ({ claim, adapter }));
}

function details(findings: readonly TrustFinding[]) {
  return findings.map(({ detail }) => detail).join("\n");
}

const nested = z.union([
  z.array(jsonValueSchema),
  z.record(z.string(), jsonValueSchema),
]);

/** Every string a declaration holds, shown on the page or not. */
function stringsIn(value: JsonValue): readonly string[] {
  const text = z.string().safeParse(value);
  if (text.success) return [text.data];
  const inside = nested.safeParse(value);
  return inside.success ? Object.values(inside.data).flatMap(stringsIn) : [];
}

const [zeroRetention] = forbiddenClaims;
// OpenAI's: on the page, with no zero retention of its own and none of OpenRouter's settings.
const openaiNote = handlingOf("openai").namedExceptions[0]?.note ?? "";
const memoryPlace =
  handlingOf("openai-openrouter-memory").processing.note ?? "";

/** One sentence of our own for each other phrase, in the order of `forbiddenClaims`. */
const otherPhrases = [
  "Every request is ZDR.",
  "Everything is processed in-country.",
  "Your words are kept in-region.",
  "What you write never leaves Australia.",
  "Your data stays in the country.",
  "Your messages are not stored.",
  "Every file is deleted immediately.",
  "The service is HIPAA compliant.",
  "Every chat is end-to-end encrypted.",
];

describe("/trust as the current code writes it, for the founders' markets", () => {
  it("is the route's own page in its own layout, from the statement a live host serves", () => {
    // The layout's frame, with its mark, around the page's own statement.
    expect(page).toContain('class="world-mark"');
    expect(page).toContain(ownSentence);
    expect(production.markets.internal).toBe(
      Object.keys(foundersMarkets).length
    );
    expect(production.generatedAt).toBe(writtenAt);
  });

  it("passes: each forbidden phrase on it is a vendor's own words, and each saying retention is off is held for us", () => {
    for (const declared of [
      "zero-retention endpoints only, on every request, and an account set to ZDR only with logging off",
      "until zero retention is active for the deployment's account",
      "while Zero Retention Mode is unavailable",
    ]) {
      expect(page).toContain(inHtml(declared));
    }
    expect(trustPageFindings(page, production, declarations)).toEqual([]);
  });

  it('fails on "We keep zero data retention for everything." in our own words', () => {
    const words = "We keep zero data retention for everything.";
    const findings = trustPageFindings(
      plantedInOurWords(page, words),
      production,
      declarations
    );
    expect(about(findings)).toEqual([
      { claim: zeroRetention, adapter: undefined },
    ]);
    expect(details(findings)).toContain(words);
    // In the one line that also holds a vendor's words, OpenRouter's carve-outs.
    const carveOuts = "in-memory-prompt-cache.";
    expect(page).toContain(carveOuts);
    const beside = trustPageFindings(
      page.replace(carveOuts, `${carveOuts} ${words}`),
      production,
      declarations
    );
    expect(about(beside)).toEqual([
      { claim: zeroRetention, adapter: undefined },
    ]);
    expect(details(beside)).toContain(words);
  });

  it("fails on a vendor's sentence saying retention is off where its declaration does not have zero retention active", async () => {
    expect(handlingOf("openai").retention.zdr.activeForUs).toBe(false);
    const findings = await reworded(
      "openai",
      openaiNote,
      "OpenAI keeps nothing: zero data retention on every request.",
      withExceptionNote
    );
    expect(about(findings)).toEqual([
      { claim: zeroRetention, adapter: "openai" },
    ]);
    expect(details(findings)).toContain("namedExceptions.0.note");
  });

  // The declarations' three ways of saying it is not ours (LHG7). No declaration says the first in
  // those words, so it is planted in OpenAI's, which has zero retention off.
  it.each([
    "its zero retention is not on our plan",
    "until zero retention is approved for us",
    "while Zero Retention Mode is unavailable",
  ])(
    'passes "%s" in a vendor\'s sentence, where its declaration has zero retention off',
    async (form) => {
      const findings = await reworded(
        "openai",
        openaiNote,
        `Requests are kept as its terms say, ${form}.`,
        withExceptionNote
      );
      expect(findings).toEqual([]);
    }
  );

  it.each(otherPhrases)("fails on %s in our own words", (words) => {
    const findings = trustPageFindings(
      plantedInOurWords(page, words),
      production,
      declarations
    );
    expect(about(findings)).toEqual([
      {
        claim: forbiddenClaims.find((claim) => claim.test(words)),
        adapter: undefined,
      },
    ]);
    expect(details(findings)).toContain(words);
  });

  it("plants a phrase for every forbidden claim, one claim each", () => {
    const planted = [
      "We keep zero data retention for everything.",
      ...otherPhrases,
    ];
    expect(
      planted.map((words) =>
        forbiddenClaims.filter((claim) => claim.test(words))
      )
    ).toEqual(forbiddenClaims.map((claim) => [claim]));
  });
});

describe("/trust as the current code writes it, on other servers", () => {
  it("passes for the ops lane's own server", async () => {
    expect(lane.vendors.map(({ adapter }) => adapter)).toContain(
      "openai-openrouter-memory"
    );
    expect(
      trustPageFindings(await trustPage(lane), lane, declarations)
    ).toEqual([]);
  });

  it("passes with every vendor the code declares on it, and fails on any of their words said once more as ours", async () => {
    const every = everyVendor();
    const written = await trustPage(every);
    expect(trustPageFindings(written, every, declarations)).toEqual([]);
    const carrying = [
      ...new Set(
        declarations.flatMap((handling) =>
          stringsIn(jsonValueSchema.parse(JSON.parse(JSON.stringify(handling))))
        )
      ),
    ].filter((text) => forbiddenClaims.some((claim) => claim.test(text)));
    expect(carrying.length).toBeGreaterThan(10);
    for (const text of carrying) {
      const findings = trustPageFindings(
        plantedInOurWords(written, text),
        every,
        declarations
      );
      expect({ text, failed: findings.length > 0 }).toEqual({
        text,
        failed: true,
      });
    }
  });
});

describe("a vendor's sentence", () => {
  it("is ours and not the vendor's once a word in it changes", () => {
    const declared = "Nothing is kept routinely: zero-retention endpoints only";
    expect(page).toContain(declared);
    const findings = trustPageFindings(
      page.replace(declared, declared.replace("routinely", "at all")),
      production,
      declarations
    );
    expect(findings.length).toBeGreaterThan(0);
    expect(new Set(findings.map(({ adapter }) => adapter))).toEqual(
      new Set([undefined])
    );
    expect(details(findings)).toContain("Nothing is kept at all");
  });

  it("passes only for a vendor on the statement the page was written from", () => {
    // The lane's server composes no OpenRouter, TypeSafe or ElevenLabs line.
    const findings = trustPageFindings(page, lane, declarations);
    expect(new Set(findings.map(({ adapter }) => adapter))).toEqual(
      new Set([undefined])
    );
    expect(details(findings)).toContain("Nothing is kept routinely");
  });

  it("is read from the code's declaration, whatever the statement says it is", async () => {
    const note = "Nothing is ever kept: zero retention for everyone.";
    const openrouter = production.vendors.find(
      ({ adapter }) => adapter === "openrouter"
    );
    if (openrouter === undefined) throw new Error("No OpenRouter line.");
    const altered: PublicStatement = {
      ...production,
      vendors: [
        ...production.vendors.filter((line) => line !== openrouter),
        {
          ...openrouter,
          handling: {
            ...openrouter.handling,
            atRest: { ...openrouter.handling.atRest, note },
          },
        },
      ],
    };
    const findings = trustPageFindings(
      await trustPage(altered),
      altered,
      declarations
    );
    expect(about(findings)).toContainEqual({
      claim: zeroRetention,
      adapter: undefined,
    });
    expect(details(findings)).toContain(note);
    const unknown: PublicStatement = {
      ...production,
      vendors: [
        ...production.vendors,
        { ...openrouter, adapter: "made-up-vendor" },
      ],
    };
    expect(about(trustPageFindings(page, unknown, declarations))).toEqual([
      { claim: undefined, adapter: "made-up-vendor" },
    ]);
  });
});

describe("a vendor's sentence saying retention is off", () => {
  it("passes for OpenRouter on the settings a person checked, and fails once that check is over 90 days old", () => {
    const later = {
      ...production,
      generatedAt: Date.parse("2027-02-12T12:00:00Z"),
    };
    const findings = trustPageFindings(page, later, declarations);
    expect(new Set(findings.map(({ adapter }) => adapter))).toEqual(
      new Set(["openrouter", "openai-openrouter-memory"])
    );
    expect(
      findings.every(
        ({ claim }) => claim !== undefined && forbiddenClaims.indexOf(claim) < 2
      )
    ).toBe(true);
  });

  it("passes in memory search's declaration where it names OpenRouter, and fails where the same words name OpenAI", async () => {
    expect(memoryPlace).toContain("OpenRouter, where the reranker is on");
    const findings = await reworded(
      "openai-openrouter-memory",
      memoryPlace,
      "OpenAI's default host states no processing place, and keeps nothing on its zero-retention endpoints. No region is claimed.",
      (handling, note) => ({
        ...handling,
        processing: { ...handling.processing, note },
      })
    );
    expect(about(findings)).toEqual([
      { claim: zeroRetention, adapter: "openai-openrouter-memory" },
    ]);
    expect(details(findings)).toContain("processing.note");
  });

  it("fails naming OpenRouter in a declaration that does not require OpenRouter's checked setting", async () => {
    expect(
      handlingOf("openai").requiredAttestations.map(({ id }) => id)
    ).not.toContain("openrouter-zdr-only");
    const findings = await reworded(
      "openai",
      openaiNote,
      memoryPlace,
      withExceptionNote
    );
    expect(about(findings)).toEqual([
      { claim: zeroRetention, adapter: "openai" },
    ]);
    expect(details(findings)).toContain("namedExceptions.0.note");
  });

  it("passes ElevenLabs saying Zero Retention Mode is unavailable, and fails it saying the mode is on", async () => {
    const unavailable =
      "ElevenLabs account: history of generated speech and transcripts is deleted on a schedule while Zero Retention Mode is unavailable";
    const on = unavailable.replace("is unavailable", "is on");
    const setting = (handling: DataHandling): DataHandling => ({
      ...handling,
      requiredAttestations: handling.requiredAttestations.map(
        ({ id, check, expected }) => ({
          id,
          check: check === unavailable ? on : check,
          expected,
        })
      ),
    });
    const registry = registryWith({
      "elevenlabs-voice": setting,
      "elevenlabs-sound": setting,
    });
    expect(page.split(unavailable)).toHaveLength(3);
    const statement = await statementOf({ ...foundersHost, registry });
    const written = await trustPage(statement);
    expect(written.split(on)).toHaveLength(3);
    const findings = trustPageFindings(
      written,
      statement,
      registry.map(({ handling }) => handling)
    );
    expect(new Set(findings.map(({ adapter }) => adapter))).toEqual(
      new Set(["elevenlabs-voice", "elevenlabs-sound"])
    );
    expect(findings.every(({ claim }) => claim === zeroRetention)).toBe(true);
  });
});
