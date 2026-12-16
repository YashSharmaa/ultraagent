/**
 * Who signed off on what, and which incidents are open. Neither holds what anyone wrote to
 * the agent: a sign-off names an obligation, a person and their evidence, and an incident
 * names markets, a time and an operator's short note. See docs/architecture.md section 14.
 */
import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** A person's record that an obligation is met. It expires, and a withdrawn one stays here. */
export const complianceSignoffs = pgTable(
  "compliance_signoffs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // `regime/obligation`, which is what `config/regimes/` names it.
    obligation: text("obligation").notNull(),
    signedBy: text("signed_by").notNull(),
    evidence: text("evidence").notNull(),
    expiresOn: date("expires_on", { mode: "string" }).notNull(),
    recordedBy: text("recorded_by").notNull(),
    recordedAt: instant("recorded_at").defaultNow().notNull(),
    // Over everything above but the time, by the ledger's key, which this database does not
    // hold. A row with no good signature opens nothing. See `listSignoffs`.
    signature: text("signature"),
    revokedAt: instant("revoked_at"),
    revokedBy: text("revoked_by"),
    revokedReason: text("revoked_reason"),
  },
  (table) => [
    check(
      "compliance_signoffs_text_check",
      sql`${table.obligation} <> '' AND ${table.signedBy} <> '' AND ${table.evidence} <> ''`
    ),
    index("compliance_signoffs_obligation_idx").on(table.obligation),
  ]
);

/**
 * An incident as an operator recorded it. Its clocks are not stored: they are read from the
 * regimes each time, so a corrected seed corrects every open incident.
 */
export const complianceIncidents = pgTable(
  "compliance_incidents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    markets: jsonb("markets").$type<readonly string[]>().notNull(),
    noticedAt: instant("noticed_at").notNull(),
    summary: text("summary").notNull(),
    // `breach` runs a regime's clocks. `vendor_account` is credit or a key that has stopped
    // working, opened by the system: nobody's data is involved, so no clock runs on it.
    kind: text("kind", { enum: ["breach", "vendor_account"] })
      .default("breach")
      .notNull(),
    // Which adapter a `vendor_account` is about, so there is one open per adapter.
    adapter: text("adapter"),
    openedBy: text("opened_by").notNull(),
    openedAt: instant("opened_at").defaultNow().notNull(),
    closedAt: instant("closed_at"),
    closedBy: text("closed_by"),
    closedReason: text("closed_reason"),
  },
  (table) => [
    index("compliance_incidents_opened_idx").on(table.openedAt),
    uniqueIndex("compliance_incidents_vendor_open_uidx")
      .on(table.adapter)
      .where(
        sql`${table.kind} = 'vendor_account' AND ${table.closedAt} IS NULL`
      ),
  ]
);
