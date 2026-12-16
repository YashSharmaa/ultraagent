/**
 * The public truth round (prefix PT, 2026-11-20): every public sentence says what the code does.
 * A separate session listed places where the public words and the code disagreed; each item here
 * holds the words to what the code does, on the real config, the real declarations and the real
 * component. Where the code was made to keep a promise, the test that holds the code is named in
 * `tests/trust/statement-map.ts` beside the sentence.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  contacts,
  type PolicySection,
  publicPages,
  textsOf,
} from "@config/public-pages";
import { publicStatement } from "@core/compliance/public-record";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { promiseLinesOf, promiseWhereOf } from "@core/app/model";
import { auditExpiresAt, telemetryRetention } from "@core/audit/retention";
import type { JsonValue } from "@core/control-plane/types";
import { controlPlaneSchema } from "@core/control-plane/types";
import { TrustStatement } from "@web/components/trust/statement";
import { localOverrides } from "../../scripts/telegram/local-run";
import { facts, replayDrills, replayRunners } from "./statement-map";
import { publicStatements } from "./statement-sources";

const declarations = adapterRegistry.map((definition) => definition.handling);
const catalog = buildAdapterCatalog(adapterRegistry);

function statementWith(overrides: Readonly<Record<string, JsonValue>> = {}) {
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "env",
        entries: Object.entries(overrides).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
  expect(effective.rejected).toEqual([]);
  return publicStatement({
    plane: effective.plane,
    policyVersion: effective.version,
    catalog,
    now: Date.parse("2026-11-20T12:00:00Z"),
    production: true,
    envFor: (adapter) =>
      Object.fromEntries(adapter.requiredEnv.map((name) => [name, "a-key"])),
  });
}

/** What a person reads: the words, with the markup out of the way. */
function text(html: string) {
  return html
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll(/\s+/gu, " ");
}

const statement = statementWith();
const words = text(
  renderToStaticMarkup(<TrustStatement statement={statement} />)
);
const { google } = publicPages.trust.sections;
const privacy: readonly PolicySection[] = publicPages.policies.privacy.sections;
const sectionOf = (heading: string) => {
  const found = privacy.find((section) => section.heading === heading);
  if (found === undefined) throw new Error(`No section "${heading}".`);
  return textsOf(found);
};
const rowOf = (retentionClass: string) => {
  const row = statement.retention.schedule.find(
    (each) => each.class === retentionClass
  );
  if (row === undefined) throw new Error(`No row "${retentionClass}".`);
  return row;
};

describe("taking access back at Google (PT4)", () => {
  // `vendorLineOf` in agent/lib/google-workspace/connect.ts: a revoke Google did not confirm
  // tells them to remove the access themselves (`disconnectRevokeFailed`).
  it("says both halves: it asks Google, and tells you when Google did not take it back", () => {
    const [, , , , , line] = google.practices;
    expect(line).not.toContain("takes them back at Google and deletes them");
    expect(line).toContain("asks Google to take them back");
    expect(line).toContain("remove its access");
  });
});

describe("when an age stop can be corrected, and by whom (PT5)", () => {
  // Said once, in the Age section, which the automatic decisions point to (fix stage two).
  const decided = sectionOf("Age");
  // `mayCorrectInWords` in core/safety/age.ts, `pnpm ctl age reverse` in scripts/ctl/age.ts, and
  // the one route to a person today, the privacy address.
  it("says exactly when a correction is open, and the one way to reach a person", () => {
    const line = decided.join(" ");
    expect(line).not.toContain("until you correct it or a person looks");
    expect(line).toContain("year of birth");
    expect(line).toContain("once");
    expect(line).toContain(contacts.privacy);
  });
});

describe("what the automatic decisions do beyond the reply (PT6)", () => {
  const decided = sectionOf("Decisions made automatically");
  it("never says they only decide how it answers, and says what each does", () => {
    // An age stop's reach is said once, in the Age section the list points to (fix stage two).
    const line = [...decided, ...sectionOf("Age")].join(" ");
    expect(decided.join(" ")).not.toContain(
      "only decides whether and how it answers you"
    );
    expect(decided.join(" ")).not.toContain("used to judge you");
    expect(line).toContain("every chat on your number");
    expect(line).toContain("for an hour");
    expect(line).toContain("how long things are kept");
  });
});

describe("what the privacy policy says is collected, and why (PT9)", () => {
  const collected = sectionOf("What it collects");
  const why = sectionOf("Why it uses it");
  // `sharedBodyOf` in core/turn/inbound-body.ts writes a shared place and contact card into the
  // message; the Telegram adapter reads the account's name and language.
  it("names the links, places, contact cards, name and language the code handles", () => {
    const line = collected.join(" ");
    for (const each of [
      "voice notes",
      "photos",
      "documents",
      "links",
      "locations",
      "contact cards",
      "name",
      "language",
    ]) {
      expect(line).toContain(each);
    }
  });

  // The chat's own beta notice names counting use (`copy.beta.usageNotice`).
  it("names counting use beside doing what you ask", () => {
    expect(why[0]).toContain("To do what you ask");
    expect(why.join(" ")).toContain("count how it is used");
  });
});

describe("the replay of deletions after a restore (PT11)", () => {
  // `pnpm ctl rights replay-erasures` is a command an operator runs; no restore runs it.
  it("says an operator runs it by hand", () => {
    const { basis } = rowOf("backups");
    expect(basis).not.toContain("replayed after any restore");
    expect(basis).toContain("by hand");
  });

  // The check reads every kind of file, so a restore script that ran the replay would trip it;
  // the drill (deploy/backup/drill.sh, which runs it three times) is the one file allowed.
  it("finds every file that runs it, a shell script among them, and only the drill does", () => {
    const runners = replayRunners();
    expect(runners).toContain("deploy/backup/drill.sh");
    expect(runners.filter((file) => !(file in replayDrills))).toEqual([]);
    expect(facts.replayByHand.check()).toBeUndefined();
  });
});

describe("the public record's plain words (PT16)", () => {
  it("says a lawyer, never counsel, anywhere on /trust", () => {
    expect(words).not.toMatch(/counsel/iu);
  });

  // A reader cannot open private notes, so a reason on /trust never points to them ("Research
  // 5.2", or a path into a private notes folder; the builder's leftover, settled by the fix stage).
  it("cites no private research section in any reason on /trust", () => {
    const cited = /\bresearch\/|\bResearch (?:section )?\d/u;
    expect(words).not.toMatch(cited);
    const sentences = [...publicStatements()].filter(([key]) =>
      key.startsWith("retention.")
    );
    expect(sentences.filter(([, sentence]) => cited.test(sentence))).toEqual(
      []
    );
  });

  it("says a lawyer, never counsel, in any public sentence the guard reads", () => {
    expect(
      [...publicStatements()]
        .filter(([, line]) => /counsel/iu.test(line))
        .map(([key]) => key)
    ).toEqual([]);
  });
});

/** The shipped file with the US market's retention changed, as the schema reads it. */
function withUs(retention: Readonly<Record<string, JsonValue>>) {
  const us = controlPlane.markets.us;
  if (us === undefined) throw new Error("No US market.");
  return controlPlaneSchema.safeParse({
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      us: { ...us, retention: { ...us.retention, ...retention } },
    },
  });
}

describe("what is published and what the purges run on cannot drift (PT10)", () => {
  // The ledger's own purge ends timing records at `telemetryRetention.spans`, and only a longer
  // market period is read from the config (`longerTracesOf`), so a shorter one would be printed
  // and never run.
  it("refuses a market period for timing records shorter than the one the purge runs", () => {
    expect(withUs({ tracesDays: telemetryRetention.spans.days }).success).toBe(
      true
    );
    expect(
      withUs({ tracesDays: telemetryRetention.spans.days - 1 }).success
    ).toBe(false);
  });

  // A ledger row's end is stamped from its tier (`auditExpiresAt`), never from the config.
  it("refuses ledger tiers other than the ones each row's end is stamped from", () => {
    expect(withUs({ auditMonths: [12, 24, 60] }).success).toBe(false);
    const at = Date.parse("2026-01-31T00:00:00Z");
    const printed = rowOf("audit").kept;
    for (const tier of ["R13", "R24", "R60"] as const) {
      const months = Math.round(
        (auditExpiresAt(at, tier) - at) / (30.4375 * 86_400_000)
      );
      expect(printed).toContain(String(months));
    }
  });
});

describe("where this deployment's data rests (PT3)", () => {
  // The founders' own run restates its place through the local run's own overrides
  // (`localOverrides`), never by editing the hosted cell, which the gates and vendor rows read.
  const local = Object.entries(
    z
      .record(z.string(), z.json())
      .parse(JSON.parse(localOverrides(controlPlane)))
  );
  const founders = statementWith(Object.fromEntries(local));
  const foundersWords = text(
    renderToStaticMarkup(<TrustStatement statement={founders} />)
  );

  it("says the founders' run is on a founder's own computer, in India, and not the hosted cell", () => {
    expect(founders.cell).toEqual(statement.cell);
    expect(founders.host).toEqual({ kind: "own_machine", country: "IN" });
    expect(foundersWords).toContain(
      "on a founder's own computer, in India, while UltraAgent is invite-only"
    );
    expect(foundersWords).not.toContain(
      "Our own database for this deployment: United States"
    );
  });

  // The Mini App's "What I keep is stored in" line reads the same statement (CX28).
  it("says the same in the Mini App's line", () => {
    const appWords = controlPlane.copy.app;
    expect(promiseWhereOf(appWords, founders)).toBe(
      "What I keep is stored on a founder's own computer, in India, while I'm invite-only."
    );
    expect(promiseWhereOf(appWords, statement)).toBe(
      "What I keep is stored in the United States."
    );
  });

  // The Mini App's privacy view builds its lines with `promiseLinesOf` and nothing else, so the
  // line a founder reads there is the one tested here (the fix stage, cold finding 1).
  it("says it in the lines the Mini App's privacy view shows, built only one way", () => {
    const appWords = controlPlane.copy.app;
    const lines = promiseLinesOf(appWords, founders);
    expect(lines).toContain(
      "What I keep is stored on a founder's own computer, in India, while I'm invite-only."
    );
    expect(lines.join("\n")).not.toMatch(/stored in (?:the )?(?:US|United)/u);
    expect(promiseLinesOf(appWords, statement)).toContain(
      "What I keep is stored in the United States."
    );
    const views = readFileSync("agent/lib/app/views.ts", "utf8");
    expect(views).toContain("promiseLinesOf(plane.copy.app,");
    expect(views).not.toMatch(/\.promiseWhere\b|\.promiseKept\b/u);
  });

  // A host's sealed copies may be kept on a machine in India (`country:IN`);
  // /trust said "kept in: IN" while Privacy said India (the second cold review, LND19).
  it("names a country a copy is kept in by its name, as Privacy does", () => {
    const withCopies = {
      ...statement,
      cell: {
        ...statement.cell,
        backups: [{ id: "backup-machine", atRest: "country:IN" }],
      },
    };
    const copies = text(
      renderToStaticMarkup(<TrustStatement statement={withCopies} />)
    );
    expect(copies).toContain("are also kept in: India.");
    expect(copies).not.toContain("kept in: IN");
  });

  it("keeps describing the hosted cell where nothing restates it", () => {
    expect(statement.host).toEqual({ kind: "cell" });
    expect(words).toContain(
      "Our own database for this deployment: United States"
    );
  });

  it("names no hosting company in either sentence", () => {
    for (const line of [
      publicPages.trust.sections.locations.ours,
      publicPages.trust.sections.locations.ownMachine,
    ]) {
      expect(line).not.toMatch(
        /digitalocean|amazon|aws|google cloud|azure|hetzner|vercel|fly\.io/iu
      );
    }
  });
});
