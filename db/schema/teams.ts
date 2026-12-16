/**
 * Teams and shared brand kits (field round 2, B9; decisions TMK1 to TMK12). A team (`teams`), the
 * people in it, each by their own yes in their own chat (`team_members`), the open invite that
 * started it, its code kept as a hash and carrying nothing of the team but its name
 * (`team_invites`), the team's one kit in the DESIGN.md shape with its logo and the theme part of
 * the team's own deck (`brand_kits`), and the references members added to it (`team_items`): a
 * template file, a file in the team folder, a call digest or a tracker row.
 *
 * How each is forgotten, exported and kept (rule 8): a member's row, their invites and their items
 * go with them (cascading keys on the user), and `departTeam` deletes them, never marks them, when
 * they leave, disconnect or forget; a kit goes with whoever added it, and with the team's last
 * admin; a team with nobody left in it goes; invites past their time are swept. An export carries
 * the teams they are in, their role and their own items (`teamsForExport`).
 * `tests/rights/coverage.test.ts` names every table.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { BrandKit } from "@core/teams/kit";
import { teamItemKinds, teamRoles } from "@core/teams/model";
import { user } from "./auth";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

const inList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

export const teams = pgTable(
  "teams",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    market: text("market").notNull(),
    /** Who started it. Kept only while they are in it; their leaving does not end the team. */
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    /**
     * The team folder's reference in the founder-chosen store (B5's Drive or SharePoint), once one
     * is set: members see what it holds only after their yes. Never a token.
     */
    folderRef: text("folder_ref"),
    /** The team's call tracker Sheet in that store (B10's), once one is made. Never a token. */
    trackerRef: text("tracker_ref"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [index("teams_created_by_idx").on(table.createdByUserId)]
);

/** One person in one team, written only by their own yes. Leaving deletes the row. */
export const teamMembers = pgTable(
  "team_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: teamRoles }).notNull(),
    /** When they said yes in their own chat: the row's reason to exist (TMK6). */
    yesAt: instant("yes_at").notNull(),
  },
  (table) => [
    uniqueIndex("team_members_team_user_idx").on(table.teamId, table.userId),
    index("team_members_user_idx").on(table.userId),
    check(
      "team_members_role_check",
      sql`${table.role} in (${inList(teamRoles)})`
    ),
  ]
);

/** An open invite: its code's hash, who made it, and when it stops working. Spent, it goes. */
export const teamInvites = pgTable(
  "team_invites",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    /** SHA-256 of the eight digits. */
    codeHash: text("code_hash").notNull(),
    invitedByUserId: text("invited_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: teamRoles }).notNull().default("member"),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("team_invites_code_idx").on(table.codeHash),
    index("team_invites_team_idx").on(table.teamId),
    index("team_invites_expires_idx").on(table.expiresAt),
    check(
      "team_invites_role_check",
      sql`${table.role} in (${inList(teamRoles)})`
    ),
  ]
);

/**
 * A team's one brand kit: the DESIGN.md-shaped kit, its logo's bytes, and the theme part of the
 * deck it was learned from, so a deck we make starts from the team's own theme (TMK7). It goes
 * with whoever added it, and with the team's last admin.
 */
export const brandKits = pgTable(
  "brand_kits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    addedByUserId: text("added_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kit: jsonb("kit").$type<BrandKit>().notNull(),
    /** The logo, base64, capped by `teams.logoBytes` in config/settings.ts. */
    logo: text("logo"),
    /** ppt/theme/theme1.xml or word/theme/theme1.xml of their file, capped by `teams.themeChars`. */
    baseTheme: text("base_theme"),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("brand_kits_team_idx").on(table.teamId),
    index("brand_kits_added_by_idx").on(table.addedByUserId),
  ]
);

/** What a member added to a team, by reference: it goes when they leave, disconnect or forget. */
export const teamItems = pgTable(
  "team_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: teamItemKinds }).notNull(),
    /** Where it lives: a store's file id, or a template's sha-256 prefix. Never its words. */
    ref: text("ref").notNull(),
    /**
     * The connected store it lives in ("google" or "microsoft"), or nothing when it is ours (a
     * template). Disconnecting that store takes the item out of the team (TMK9).
     */
    store: text("store"),
    title: text("title").notNull(),
    /**
     * The chat it was added from (round 3b, WCF8), so "forget this conversation" reaches exactly
     * the items made there. Empty for an item from before the column, which such a forget reaches
     * only where that chat is their one chat.
     */
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("team_items_team_idx").on(table.teamId, table.createdAt),
    index("team_items_user_idx").on(table.userId),
    index("team_items_conversation_idx").on(table.userId, table.conversationId),
    uniqueIndex("team_items_ref_idx").on(table.teamId, table.kind, table.ref),
    check(
      "team_items_kind_check",
      sql`${table.kind} in (${inList(teamItemKinds)})`
    ),
  ]
);
