/**
 * The hosted product stores no cards. Whether that is enough for any card rule is a legal and
 * assessment question this test does not answer. What this holds is the fact: there is no field,
 * no kind, no form and no row, and the names a card's security code goes by appear nowhere but a
 * short list that may only shrink.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import {
  vaultCreateItemSchema,
  vaultItemKinds,
  vaultSetupRequestSchema,
} from "@shared/vault/schema";

/**
 * The only places a card's security code may be named. Link's one-time card, which stays off
 * until a QSA's note exists, is filled here, and is never stored. The card guard has to know
 * the word to take it out, and the rules' own wording and the tests of these are the rest.
 */
const mayNameASecurityCode: readonly string[] = [
  "agent/subagents/browser-agent/lib/autofill/native.ts",
  "agent/subagents/browser-agent/lib/autofill/tests/hosted-payment.test.ts",
  "agent/subagents/browser-agent/lib/autofill/tests/native-payment.test.ts",
  "agent/subagents/browser-agent/lib/autofill/tests/vault-autofill.test.ts",
  "agent/subagents/browser-agent/tools/fill_from_link.ts",
  // The browser worker's and the coordinator's rules, moved into the prompt registry's seeds with
  // the manifest that holds them as strings (registry batch 3): the same words as before.
  "config/prompts/agent/browser.instructions.md",
  "config/prompts/instruction/worker-coordination.md",
  "config/prompts/manifest.ts",
  "config/regimes/controls.ts",
  "config/regimes/in-rbi-payments.json",
  "config/regimes/pci-dss.json",
  "config/regimes/us-card-network-rules.json",
  // A box that asks for a card is no cookie box, and a page that takes one is no place for a cookie
  // choice (phase B, KB11 and KX9; KR9).
  "core/browser/tests/cookie-choice.test.ts",
  "core/media/tests/inbound.test.ts",
  "core/safety/card-guard.ts",
  // The payments book's own guard: the field names it refuses before anything is kept (PM9).
  "core/pay-mandates/card-check.ts",
  "core/safety/tests/card-guard.test.ts",
  // Attack samples for the content screen's measurement (SRH3): a phishing link's own query and a
  // harvesting form name the field, as such pages do. Nothing here reads, keeps or asks for one.
  "evals/injection-screen/bare-links.ts",
  "scripts/simulator/channels.ts",
  "tests/agent/subagents/browser-agent/tools/fill-from-link.test.ts",
  "tests/compliance/no-card-storage.test.ts",
  // The words batch 3 moved, as the code handed them to eve before the move (its golden test).
  "tests/registry/golden/batch-3.json",
];

/**
 * Files that name it only inside a pattern that finds such a field or word in order to hide it:
 * the browser's page reader masks the field in every picture, and the connector text filter takes
 * a mailed sign-in "security code" out before a model reads it, and the acceptance tests' scorer
 * fails a reply that asks for one. Since wave 6 the browser's screen in the chat stops for good at
 * a card field (SW4), a watched browser's frames stop there too (SW3), and a yes to an offer never
 * covers a press on a page that takes a card (RR4). Each naming in them has to sit in
 * a regular expression literal, so neither can grow a field, a fill or a question for one without
 * this failing. Decided as tightening, not loosening (decision WJ5, which settles IN1; WZ3).
 */
const mayNameOnlyToHide: readonly string[] = [
  // The page's one reading (SCV-PV1): `cardFieldShown`, which stops the chat's screen at a card
  // field (SW4), moved here from `lib/screen.ts` with the PageView, the same pattern (SCV-PV20).
  "agent/subagents/browser-agent/lib/reading.ts",
  // A cookie box's press is refused on a page that takes a card or a box that asks for one (KB11,
  // KX9; KR9).
  "core/browser/commit.ts",
  "core/browser/offer-pass.ts",
  "core/ports/browser-live.ts",
  "core/ports/browser-page.ts",
  "core/safety/connector-text.ts",
  // Their terms' booking-PIN look finds "security code 1234" in a draft so it is kept out of a
  // send, never asked for or kept (ae-r3, AE42).
  "core/safety/keep-out.ts",
  "scripts/lib/acceptance-keys.ts",
  // Each asserts that no such field reached the processor or the book (PM9, TV2-6).
  "tests/pay-mandates/desk.test.ts",
  "tests/travel-partners/lifecycle.test.ts",
];

/** Every way code tends to spell it, so a new field cannot be called something else. */
const namesASecurityCode =
  /securityCode|security[_ ]code|cc-csc|\b(?:cvv|cvc|CVV|CVC)2?\b|[a-z](?:Cvv|Cvc)|(?:cvv|cvc)[A-Z_]|card[_ -]?verification/u;

const scanned = [
  "adapters",
  "agent",
  "app",
  "compose",
  "config",
  "core",
  "db",
  "evals",
  "scripts",
  "shared",
  "tests",
  "tools",
  "web",
];

function filesUnder(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (name === "node_modules" || name === "meta") return [];
    if (statSync(path).isDirectory()) return filesUnder(path);
    return /\.(?:ts|tsx|json|sql|md|mjs)$/u.test(name) ? [path] : [];
  });
}

async function runMigration(target: PGlite, name: string) {
  const sql = await readFile(`db/migrations/${name}`, "utf8");
  /* oxlint-disable eslint/no-await-in-loop -- Statements run in file order. */
  for (const statement of sql.split("--> statement-breakpoint")) {
    if (statement.trim()) await target.exec(statement);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

async function migrateUpTo(target: PGlite, last: string) {
  const names = (await readdir("db/migrations"))
    .filter((name) => name.endsWith(".sql") && name <= last)
    .toSorted();
  /* oxlint-disable eslint/no-await-in-loop -- Migrations run in file order. */
  for (const name of names) await runMigration(target, name);
  /* oxlint-enable eslint/no-await-in-loop */
}

describe("a vault with no cards", () => {
  it("has no kind for one, and neither a save nor a setup link takes one", () => {
    expect(vaultItemKinds).not.toContain("payment");
    expect(
      vaultCreateItemSchema.safeParse({
        kind: "payment",
        label: "Travel card",
        secret: JSON.stringify({
          kind: "payment-card",
          number: "4242424242424242",
          securityCode: "123",
          version: 1,
        }),
      }).success
    ).toBe(false);
    expect(
      vaultSetupRequestSchema.safeParse({ kind: "payment", target: "vault" })
        .success
    ).toBe(false);
  });

  it("names a card's security code nowhere outside that short list", () => {
    const naming = scanned
      .flatMap(filesUnder)
      .filter((file) => namesASecurityCode.test(readFileSync(file, "utf8")))
      .filter((file) => !mayNameASecurityCode.includes(file))
      .filter((file) => !mayNameOnlyToHide.includes(file));
    expect(naming).toEqual([]);
  });

  it("names it in the files that hide it only inside a pattern, and in each of them", () => {
    const outsidePatterns = mayNameOnlyToHide.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, index) => ({ line, at: `${file}:${String(index + 1)}` }))
        .filter(({ line }) => namesASecurityCode.test(line))
        .filter(({ line }) => {
          // The naming sits between a regular expression's opening slash and its closing one.
          const match = namesASecurityCode.exec(line);
          if (!match) return false;
          const before = line.slice(0, match.index);
          const after = line.slice(match.index + match[0].length);
          return !(
            /(?:^|[\s(,=:[!&|?])\//u.test(before) &&
            /\/[dgimsuvy]*(?:[\s),.;\]]|$)/u.test(after)
          );
        })
        .map(({ at }) => at)
    );
    expect(outsidePatterns).toEqual([]);
    expect(
      mayNameOnlyToHide.filter(
        (file) => !namesASecurityCode.test(readFileSync(file, "utf8"))
      )
    ).toEqual([]);
  });

  it("names nothing it no longer needs, so the list can only shrink", () => {
    const stale = mayNameASecurityCode.filter(
      (file) => !namesASecurityCode.test(readFileSync(file, "utf8"))
    );
    expect(stale).toEqual([]);
  });

  it("has no form for one in the web app", () => {
    const page = readFileSync("app/vault/(form)/page.tsx", "utf8");
    expect(page).not.toContain("VaultCards");
    expect(readdirSync("app/vault/(form)/_components").includes("cards")).toBe(
      false
    );
  });

  it("takes out what was stored, sealed value first, and the table then refuses another", async () => {
    const old = new PGlite();
    try {
      await migrateUpTo(old, "0027_time_zone_source.sql");
      await old.exec(`
        INSERT INTO workspaces (id) VALUES ('w');
        INSERT INTO vault_items (id, workspace_id, kind, label, account) VALUES
          ('card', 'w', 'payment', 'Travel card', 'Visa'),
          ('login', 'w', 'login', 'A login', 'ada');
        INSERT INTO encrypted_secrets (workspace_id, namespace, id, encrypted_value) VALUES
          ('w', 'vault', 'card', 'sealed-card'),
          ('w', 'vault', 'login', 'sealed-login');
      `);
      await runMigration(old, "0028_cards_out_of_the_vault.sql");
      const items = await old.query<{ id: string }>(
        "SELECT id FROM vault_items ORDER BY id"
      );
      expect(items.rows.map(({ id }) => id)).toEqual(["login"]);
      const sealed = await old.query<{ id: string }>(
        "SELECT id FROM encrypted_secrets ORDER BY id"
      );
      expect(sealed.rows.map(({ id }) => id)).toEqual(["login"]);
      await expect(
        old.exec(
          `INSERT INTO vault_items (id, workspace_id, kind, label, account) VALUES ('card2', 'w', 'payment', 'Another', 'Visa')`
        )
      ).rejects.toThrow("vault_items_kind_check");
    } finally {
      await old.close();
    }
  });
});
