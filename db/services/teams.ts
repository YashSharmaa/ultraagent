/**
 * Teams and shared brand kits on any replica (field round 2, B9; decisions TMK1 to TMK12). A person
 * is in a team only by their own yes: `joinTeam` is the one writer of a member row, and it runs
 * from the joiner's own chat. Every read of what a team holds joins through that row, so nothing
 * reaches anyone before it exists. `departTeam` is the one way out, for a leave, a disconnect, a
 * forget or an admin's removal, and it takes the member's items, their invites and any kit they
 * added in one transaction, so their access and their things go in the same turn; a kit left with
 * no admin goes too, and a team with nobody in it ends.
 */
import { createHash } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { kitWordsOf } from "@core/teams/kit";
import type { BrandKit } from "@core/teams/kit";
import type {
  DepartureReason,
  TeamItemKind,
  TeamRole,
} from "@core/teams/model";
import { runsTeam } from "@core/teams/model";
import {
  brandKits,
  teamInvites,
  teamItems,
  teamMembers,
  teams,
} from "../schema/teams";
import type { MessagingDatabase } from "./messaging";

type Db<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = MessagingDatabase<TQuery, TSchema>;

function teamCodeHash(code: string) {
  return createHash("sha256").update(`team:${code}`).digest("hex");
}

/** Their membership of one team, or nothing: the row every read below goes through. */
async function membershipOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, teamId: string, userId: string) {
  const [row] = await database
    .select({ role: teamMembers.role, yesAt: teamMembers.yesAt })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
    .limit(1);
  return row;
}

/** The teams they said yes to, newest yes first, with their role and the team's size. */
export async function teamsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  return database
    .select({
      id: teams.id,
      name: teams.name,
      role: teamMembers.role,
      yesAt: teamMembers.yesAt,
      members: sql<number>`(select count(*)::int from ${teamMembers} m where m.team_id = ${teams.id})`,
      hasKit: sql<boolean>`exists (select 1 from ${brandKits} k where k.team_id = ${teams.id})`,
    })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(eq(teamMembers.userId, userId))
    .orderBy(desc(teamMembers.yesAt), asc(teams.name));
}

export type TeamRefusal =
  | "too_many_teams"
  | "not_admin"
  | "not_member"
  | "full"
  | "wrong_code"
  | "expired"
  | "already_in";

/** A new team with them as its first admin, their yes being the ask that made it. */
export async function createTeam<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly name: string;
    readonly market: string;
    readonly now: number;
    readonly maxTeamsPerPerson: number;
  }
): Promise<
  | { readonly ok: true; readonly teamId: string }
  | { readonly ok: false; readonly why: TeamRefusal }
> {
  return database.transaction(async (tx) => {
    const [count] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(teamMembers)
      .where(eq(teamMembers.userId, input.userId));
    if ((count?.n ?? 0) >= input.maxTeamsPerPerson)
      return { ok: false, why: "too_many_teams" };
    const [team] = await tx
      .insert(teams)
      .values({
        name: input.name,
        market: input.market,
        createdByUserId: input.userId,
      })
      .returning({ id: teams.id });
    if (!team) throw new Error("A team was not written.");
    await tx.insert(teamMembers).values({
      teamId: team.id,
      userId: input.userId,
      role: "admin",
      yesAt: new Date(input.now),
    });
    return { ok: true, teamId: team.id };
  });
}

/** An invite an admin makes: its code, stored as a hash, for them to pass on themselves. */
export async function inviteToTeam<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly teamId: string;
    readonly userId: string;
    readonly code: string;
    readonly role: TeamRole;
    readonly now: number;
    readonly hours: number;
    readonly maxMembers: number;
  }
): Promise<
  | { readonly ok: true; readonly expiresAt: Date }
  | { readonly ok: false; readonly why: TeamRefusal }
> {
  const me = await membershipOf(database, input.teamId, input.userId);
  if (!runsTeam(me)) return { ok: false, why: me ? "not_admin" : "not_member" };
  const [size] = await database
    .select({
      n: sql<number>`(select count(*)::int from ${teamMembers} where team_id = ${input.teamId}) + (select count(*)::int from ${teamInvites} where team_id = ${input.teamId} and expires_at > ${new Date(input.now)})`,
    })
    .from(teams)
    .where(eq(teams.id, input.teamId));
  if ((size?.n ?? 0) >= input.maxMembers) return { ok: false, why: "full" };
  const expiresAt = new Date(input.now + input.hours * 3_600_000);
  await database.insert(teamInvites).values({
    teamId: input.teamId,
    codeHash: teamCodeHash(input.code),
    invitedByUserId: input.userId,
    role: input.role,
    expiresAt,
  });
  return { ok: true, expiresAt };
}

/** What an open code shows before a yes: the team's name and size, and nothing it holds. */
export async function inviteNamed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, code: string, now: number) {
  const [row] = await database
    .select({
      teamId: teams.id,
      name: teams.name,
      expiresAt: teamInvites.expiresAt,
      members: sql<number>`(select count(*)::int from ${teamMembers} m where m.team_id = ${teams.id})`,
    })
    .from(teamInvites)
    .innerJoin(teams, eq(teams.id, teamInvites.teamId))
    .where(eq(teamInvites.codeHash, teamCodeHash(code)))
    .limit(1);
  if (!row) return undefined;
  return row.expiresAt.getTime() > now
    ? { ...row, open: true as const }
    : { ...row, open: false as const };
}

/**
 * Their yes to a code, from their own chat: the one place a member row is written. The code is
 * spent by the same statement that reads it, so of two taps only one joins.
 */
export async function joinTeam<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly code: string;
    readonly userId: string;
    readonly now: number;
    readonly maxTeamsPerPerson: number;
  }
): Promise<
  | {
      readonly ok: true;
      readonly teamId: string;
      readonly name: string;
      readonly role: TeamRole;
    }
  | { readonly ok: false; readonly why: TeamRefusal }
> {
  return database.transaction(async (tx) => {
    const [open] = await tx
      .select({
        id: teamInvites.id,
        teamId: teamInvites.teamId,
        expiresAt: teamInvites.expiresAt,
      })
      .from(teamInvites)
      .where(eq(teamInvites.codeHash, teamCodeHash(input.code)))
      .limit(1);
    if (!open) return { ok: false, why: "wrong_code" };
    if (open.expiresAt.getTime() <= input.now) {
      await tx.delete(teamInvites).where(eq(teamInvites.id, open.id));
      return { ok: false, why: "expired" };
    }
    const [already] = await tx
      .select({ id: teamMembers.id })
      .from(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, open.teamId),
          eq(teamMembers.userId, input.userId)
        )
      );
    if (already) return { ok: false, why: "already_in" };
    const [count] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(teamMembers)
      .where(eq(teamMembers.userId, input.userId));
    if ((count?.n ?? 0) >= input.maxTeamsPerPerson)
      return { ok: false, why: "too_many_teams" };
    // Spent by the statement that takes it, so of two taps on one code only one joins.
    const [spent] = await tx
      .delete(teamInvites)
      .where(eq(teamInvites.id, open.id))
      .returning({ teamId: teamInvites.teamId, role: teamInvites.role });
    if (!spent) return { ok: false, why: "wrong_code" };
    const written = await tx
      .insert(teamMembers)
      .values({
        teamId: spent.teamId,
        userId: input.userId,
        role: spent.role,
        yesAt: new Date(input.now),
      })
      .onConflictDoNothing()
      .returning({ id: teamMembers.id });
    if (written.length === 0) return { ok: false, why: "already_in" };
    const [team] = await tx
      .select({ name: teams.name })
      .from(teams)
      .where(eq(teams.id, spent.teamId));
    return {
      ok: true,
      teamId: spent.teamId,
      name: team?.name ?? "",
      role: spent.role,
    };
  });
}

// The kit ----------------------------------------------------------------------------------------

/** The team's kit, set by an admin: its data, its logo and its deck's theme part, one per team. */
export async function setTeamKit<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly teamId: string;
    readonly userId: string;
    readonly kit: BrandKit;
    readonly logo?: Uint8Array | undefined;
    readonly baseTheme?: string | undefined;
    readonly now: number;
    /** The chat the kit was set from, kept on its template's item (WCF8). */
    readonly conversationId?: string | undefined;
  }
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly why: TeamRefusal }
> {
  return database.transaction(async (tx) => {
    const [me] = await tx
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, input.teamId),
          eq(teamMembers.userId, input.userId)
        )
      );
    if (!runsTeam(me))
      return { ok: false, why: me ? "not_admin" : "not_member" };
    const values = {
      teamId: input.teamId,
      addedByUserId: input.userId,
      kit: input.kit,
      logo: input.logo ? Buffer.from(input.logo).toString("base64") : null,
      baseTheme: input.baseTheme ?? null,
      updatedAt: new Date(input.now),
    };
    await tx
      .insert(brandKits)
      .values(values)
      .onConflictDoUpdate({ target: brandKits.teamId, set: values });
    // The old template's reference goes with the old kit: one template a team.
    await tx
      .delete(teamItems)
      .where(
        and(eq(teamItems.teamId, input.teamId), eq(teamItems.kind, "template"))
      );
    if (input.kit.template) {
      await tx.insert(teamItems).values({
        teamId: input.teamId,
        userId: input.userId,
        kind: "template",
        ref: input.kit.template.ref,
        title: input.kit.template.name,
        conversationId: input.conversationId ?? null,
      });
    }
    return { ok: true };
  });
}

/**
 * The kit they see, through their own member row: for the team named, or for the one team of
 * theirs that has a kit. Several teams with kits and none named is a choice for them, not a guess.
 */
export async function kitSeenBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string, teamId?: string) {
  const rows = await database
    .select({
      teamId: teams.id,
      teamName: teams.name,
      kit: brandKits.kit,
      logo: brandKits.logo,
      baseTheme: brandKits.baseTheme,
    })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .innerJoin(brandKits, eq(brandKits.teamId, teamMembers.teamId))
    .where(
      teamId === undefined
        ? eq(teamMembers.userId, userId)
        : and(eq(teamMembers.userId, userId), eq(teamMembers.teamId, teamId))
    )
    .orderBy(desc(teamMembers.yesAt));
  if (rows.length !== 1) {
    return {
      kit: undefined,
      choices: rows.map((row) => ({ teamId: row.teamId, name: row.teamName })),
    };
  }
  const [row] = rows;
  if (!row) return { kit: undefined, choices: [] };
  return {
    kit: {
      teamId: row.teamId,
      teamName: row.teamName,
      kit: row.kit,
      logo: row.logo
        ? new Uint8Array(Buffer.from(row.logo, "base64"))
        : undefined,
      baseTheme: row.baseTheme ?? undefined,
    },
    choices: [],
  };
}

// The team's folder and tracker ------------------------------------------------------------------

/** Where the team's files go and its call tracker lives (B5's store, B10's tracker): admins only. */
export async function setTeamFolder<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly teamId: string;
    readonly userId: string;
    readonly folderRef?: string | undefined;
    readonly trackerRef?: string | undefined;
  }
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly why: TeamRefusal }
> {
  const me = await membershipOf(database, input.teamId, input.userId);
  if (!runsTeam(me)) return { ok: false, why: me ? "not_admin" : "not_member" };
  const set: Partial<
    Pick<typeof teams.$inferInsert, "folderRef" | "trackerRef">
  > = {};
  if (input.folderRef !== undefined) set.folderRef = input.folderRef;
  if (input.trackerRef !== undefined) set.trackerRef = input.trackerRef;
  if (Object.keys(set).length > 0) {
    await database.update(teams).set(set).where(eq(teams.id, input.teamId));
  }
  return { ok: true };
}

/**
 * The team's call tracker, kept once (B10's item 5, decision RTP3): an admin's Sheet becomes the
 * team's only where none is kept yet, so of two made at once only one is the tracker, and the
 * caller bins the other. Returns the tracker the team has now, or a refusal.
 */
export async function claimTeamTracker<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly teamId: string;
    readonly userId: string;
    readonly trackerRef: string;
  }
): Promise<
  | { readonly ok: true; readonly trackerRef: string; readonly ours: boolean }
  | { readonly ok: false; readonly why: TeamRefusal }
> {
  const me = await membershipOf(database, input.teamId, input.userId);
  if (!runsTeam(me)) return { ok: false, why: me ? "not_admin" : "not_member" };
  const claimed = await database
    .update(teams)
    .set({ trackerRef: input.trackerRef })
    .where(and(eq(teams.id, input.teamId), isNull(teams.trackerRef)))
    .returning({ trackerRef: teams.trackerRef });
  if (claimed.length > 0) {
    return { ok: true, trackerRef: input.trackerRef, ours: true };
  }
  const [team] = await database
    .select({ trackerRef: teams.trackerRef })
    .from(teams)
    .where(eq(teams.id, input.teamId));
  return team?.trackerRef
    ? { ok: true, trackerRef: team.trackerRef, ours: false }
    : { ok: false, why: "not_member" };
}

/**
 * A team as call filing reads it (B10's `CallTeam`), for one of its members only: its folder, its
 * tracker and who said yes. For anyone else, nothing.
 */
export async function teamForFiling<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, teamId: string, userId: string) {
  const me = await membershipOf(database, teamId, userId);
  if (!me) return undefined;
  const [team] = await database
    .select({ folderRef: teams.folderRef, trackerRef: teams.trackerRef })
    .from(teams)
    .where(eq(teams.id, teamId));
  if (!team) return undefined;
  const members = await database
    .select({
      userId: teamMembers.userId,
      yesAt: teamMembers.yesAt,
      role: teamMembers.role,
    })
    .from(teamMembers)
    .where(eq(teamMembers.teamId, teamId));
  return {
    teamId,
    folderId: team.folderRef ?? "",
    trackerFileId: team.trackerRef ?? "",
    members,
  };
}

// Items ------------------------------------------------------------------------------------------

/** A reference a member adds to their team. Not a member, nothing is written. */
export async function addTeamItem<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly teamId: string;
    readonly userId: string;
    readonly kind: TeamItemKind;
    readonly ref: string;
    readonly title: string;
    readonly store?: "google" | "microsoft" | undefined;
    /** The chat it was added from, so a forget of that chat reaches it exactly (WCF8). */
    readonly conversationId?: string | undefined;
  }
): Promise<
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly why: TeamRefusal }
> {
  const me = await membershipOf(database, input.teamId, input.userId);
  if (!me) return { ok: false, why: "not_member" };
  const [row] = await database
    .insert(teamItems)
    .values(input)
    .onConflictDoUpdate({
      target: [teamItems.teamId, teamItems.kind, teamItems.ref],
      set: { title: input.title },
    })
    .returning({ id: teamItems.id });
  if (!row) throw new Error("A team item was not written.");
  return { ok: true, id: row.id };
}

/** What a team holds, for one of its members; for anyone else, nothing. */
export async function teamItemsSeenBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string, teamId: string) {
  return database
    .select({
      id: teamItems.id,
      kind: teamItems.kind,
      ref: teamItems.ref,
      title: teamItems.title,
      createdAt: teamItems.createdAt,
      mine: sql<boolean>`${teamItems.userId} = ${userId}`,
    })
    .from(teamItems)
    .innerJoin(
      teamMembers,
      and(
        eq(teamMembers.teamId, teamItems.teamId),
        eq(teamMembers.userId, userId)
      )
    )
    .where(eq(teamItems.teamId, teamId))
    .orderBy(desc(teamItems.createdAt));
}

// Leaving ----------------------------------------------------------------------------------------

/** A call digest's Doc or a tracker row of theirs: what still sits in the team's store. */
export interface CallItemRef {
  readonly kind: "call-digest" | "tracker-row";
  readonly ref: string;
}

function callItemsAmong(
  items: readonly { readonly kind: TeamItemKind; readonly ref: string }[]
): CallItemRef[] {
  return items.flatMap(({ kind, ref }) =>
    kind === "call-digest" || kind === "tracker-row" ? [{ kind, ref }] : []
  );
}

/**
 * One member out of one team, with everything of theirs in it, in one transaction: their items,
 * the invites they made, any kit they added, then their row. Once no admin is left, the team's kit
 * goes; once nobody is left, the team does. An admin removing someone passes `by`.
 */
export async function departTeam<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly teamId: string;
    readonly userId: string;
    readonly reason: DepartureReason;
    readonly by?: string | undefined;
  }
): Promise<
  | {
      readonly ok: true;
      readonly items: number;
      /** Their call digests and tracker rows among them, still in the team's store (WCF6). */
      readonly callItems: readonly CallItemRef[];
      readonly kitGone: boolean;
      readonly teamEnded: boolean;
    }
  | { readonly ok: false; readonly why: TeamRefusal }
> {
  return database.transaction(async (tx) => {
    if (input.reason === "removed") {
      const [by] = await tx
        .select({ role: teamMembers.role })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.teamId, input.teamId),
            eq(teamMembers.userId, input.by ?? "")
          )
        );
      if (!runsTeam(by)) return { ok: false, why: "not_admin" };
    }
    const gone = await tx
      .delete(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, input.teamId),
          eq(teamMembers.userId, input.userId)
        )
      )
      .returning({ id: teamMembers.id });
    if (gone.length === 0) return { ok: false, why: "not_member" };
    const items = await tx
      .delete(teamItems)
      .where(
        and(
          eq(teamItems.teamId, input.teamId),
          eq(teamItems.userId, input.userId)
        )
      )
      .returning({
        id: teamItems.id,
        kind: teamItems.kind,
        ref: teamItems.ref,
      });
    await tx
      .delete(teamInvites)
      .where(
        and(
          eq(teamInvites.teamId, input.teamId),
          eq(teamInvites.invitedByUserId, input.userId)
        )
      );
    const theirKit = await tx
      .delete(brandKits)
      .where(
        and(
          eq(brandKits.teamId, input.teamId),
          eq(brandKits.addedByUserId, input.userId)
        )
      )
      .returning({ id: brandKits.id });
    const [left] = await tx
      .select({
        members: sql<number>`count(*)::int`,
        admins: sql<number>`count(*) filter (where ${teamMembers.role} = 'admin')::int`,
      })
      .from(teamMembers)
      .where(eq(teamMembers.teamId, input.teamId));
    let kitGone = theirKit.length > 0;
    if ((left?.admins ?? 0) === 0) {
      const orphan = await tx
        .delete(brandKits)
        .where(eq(brandKits.teamId, input.teamId))
        .returning({ id: brandKits.id });
      kitGone ||= orphan.length > 0;
      // Nobody can make a new one, so the template's reference goes with it.
      await tx
        .delete(teamItems)
        .where(
          and(
            eq(teamItems.teamId, input.teamId),
            eq(teamItems.kind, "template")
          )
        );
      await tx.delete(teamInvites).where(eq(teamInvites.teamId, input.teamId));
    }
    const teamEnded = (left?.members ?? 0) === 0;
    if (teamEnded) await tx.delete(teams).where(eq(teams.id, input.teamId));
    return {
      ok: true,
      items: items.length,
      callItems: callItemsAmong(items),
      kitGone,
      teamEnded,
    };
  });
}

/**
 * Their items that live in a store they just disconnected, out of every team at once (TMK9): the
 * team can no longer reach those files through them, so the team no longer lists them.
 */
export async function departStore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  userId: string,
  store: "google" | "microsoft"
) {
  const gone = await database
    .delete(teamItems)
    .where(and(eq(teamItems.userId, userId), eq(teamItems.store, store)))
    .returning({ id: teamItems.id });
  return gone.length;
}

/**
 * What they put in their teams that a forget reaches, in one transaction (TMK9; F2Y7b, RTP1):
 * their items (a template, a file, a call digest, a tracker row) and the kits they set, by word,
 * by time, or both. By word, an item's title or a kit's own words from them (`kitWordsOf`) must
 * say one; by time, an item added from `from` on, or a kit they set or changed from then. Only
 * rows of theirs are read, so nothing another member put there is touched; a kit that goes takes
 * its template's reference with it, as a new kit does (one template a team). Returns what went,
 * by kind, with the call items' references, which still sit in the team's store.
 */
export async function forgetTeamItemsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly mentions?: ((text: string) => boolean) | undefined;
    readonly from?: Date | undefined;
    /**
     * Their call digests whose Docs say the words, read from the store (R3Y4): each goes with its
     * tracker row, though its title says only the day.
     */
    readonly digestsSaying?: readonly string[] | undefined;
    /**
     * "Forget this conversation" where they have other chats (WCF8): only items added from this
     * chat are reached. Items from before the column and kits say no chat, so they stay, counted
     * in `stayed` for the receipt to say so. Left out, every chat's are reached.
     */
    readonly conversationId?: string | undefined;
  }
) {
  const { userId, mentions, from, conversationId } = input;
  const saying = new Set(input.digestsSaying ?? []);
  const said = (item: { readonly kind: string; readonly ref: string }) =>
    (item.kind === "call-digest" && saying.has(item.ref)) ||
    (item.kind === "tracker-row" &&
      saying.has(item.ref.slice(item.ref.indexOf("/") + 1)));
  return database.transaction(async (tx) => {
    const inStretch = await tx
      .select({
        id: teamItems.id,
        teamId: teamItems.teamId,
        kind: teamItems.kind,
        ref: teamItems.ref,
        title: teamItems.title,
        conversationId: teamItems.conversationId,
      })
      .from(teamItems)
      .where(
        from === undefined
          ? eq(teamItems.userId, userId)
          : and(eq(teamItems.userId, userId), gte(teamItems.createdAt, from))
      );
    const items =
      conversationId === undefined
        ? inStretch
        : inStretch.filter((item) => item.conversationId === conversationId);
    const unattributed =
      conversationId === undefined
        ? 0
        : inStretch.filter(
            (item) =>
              item.conversationId === null &&
              (mentions === undefined || mentions(item.title) || said(item))
          ).length;
    const allKits = await tx
      .select({
        id: brandKits.id,
        teamId: brandKits.teamId,
        kit: brandKits.kit,
      })
      .from(brandKits)
      .where(
        from === undefined
          ? eq(brandKits.addedByUserId, userId)
          : and(
              eq(brandKits.addedByUserId, userId),
              gte(brandKits.updatedAt, from)
            )
      );
    // A kit says no chat, so a forget of one chat among several leaves it, and says so.
    const kits = conversationId === undefined ? allKits : [];
    const kitsGone = kits.filter(
      ({ kit }) => mentions === undefined || kitWordsOf(kit).some(mentions)
    );
    const itemsGone = items.filter(
      (item) => mentions === undefined || mentions(item.title) || said(item)
    );
    const gone = new Set(itemsGone.map(({ id }) => id));
    if (kitsGone.length > 0) {
      await tx.delete(brandKits).where(
        inArray(
          brandKits.id,
          kitsGone.map(({ id }) => id)
        )
      );
      // The template's reference goes with its kit: the one who set the kit added it.
      const templates = await tx
        .delete(teamItems)
        .where(
          and(
            eq(teamItems.userId, userId),
            inArray(
              teamItems.teamId,
              kitsGone.map(({ teamId }) => teamId)
            ),
            eq(teamItems.kind, "template")
          )
        )
        .returning({ id: teamItems.id });
      for (const { id } of templates) gone.add(id);
    }
    if (itemsGone.length > 0) {
      await tx.delete(teamItems).where(
        inArray(
          teamItems.id,
          itemsGone.map(({ id }) => id)
        )
      );
    }
    return {
      items: gone.size,
      kits: kitsGone.length,
      stayed:
        unattributed +
        (kits.length === allKits.length
          ? 0
          : allKits.filter(
              ({ kit }) =>
                mentions === undefined || kitWordsOf(kit).some(mentions)
            ).length),
      callItems: itemsGone.flatMap(({ kind, ref }) =>
        kind === "call-digest" || kind === "tracker-row" ? [{ kind, ref }] : []
      ),
    };
  });
}

/** Their call digests in every team, from a time or all, for a forget to read (R3Y4). */
export async function callDigestItemsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly userId: string; readonly from?: Date | undefined }
) {
  const rows = await database
    .select({ userId: teamItems.userId, ref: teamItems.ref })
    .from(teamItems)
    .where(
      and(
        eq(teamItems.userId, input.userId),
        eq(teamItems.kind, "call-digest"),
        input.from === undefined
          ? undefined
          : gte(teamItems.createdAt, input.from)
      )
    )
    .orderBy(desc(teamItems.createdAt));
  return rows.map(({ userId, ref }) => ({
    userId,
    kind: "call-digest" as const,
    ref,
  }));
}

/** Out of every team at once: their disconnect of teams, or their forget (TMK9). */
export async function departAllTeams<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  userId: string,
  reason: Extract<DepartureReason, "disconnected" | "forgotten">
) {
  const mine = await database
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(eq(teamMembers.userId, userId));
  let items = 0;
  const callItems: CallItemRef[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One team at a time, each its own transaction. */
  for (const { teamId } of mine) {
    const out = await departTeam(database, { teamId, userId, reason });
    if (out.ok) {
      items += out.items;
      callItems.push(...out.callItems);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // An invite they made to a team they already left, or a kit row they added there, goes too.
  await database
    .delete(teamInvites)
    .where(eq(teamInvites.invitedByUserId, userId));
  await database.delete(brandKits).where(eq(brandKits.addedByUserId, userId));
  const stray = await database
    .delete(teamItems)
    .where(eq(teamItems.userId, userId))
    .returning({ kind: teamItems.kind, ref: teamItems.ref });
  callItems.push(...callItemsAmong(stray));
  return { teams: mine.length, items, callItems };
}

/** What an export carries: the teams they are in, their role, and their own items. */
export async function teamsForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, userId: string) {
  const memberships = await teamsOf(database, userId);
  const items = await database
    .select({
      teamId: teamItems.teamId,
      kind: teamItems.kind,
      ref: teamItems.ref,
      title: teamItems.title,
      createdAt: teamItems.createdAt,
    })
    .from(teamItems)
    .where(eq(teamItems.userId, userId));
  const kits = await database
    .select({ teamId: brandKits.teamId, kit: brandKits.kit })
    .from(brandKits)
    .where(eq(brandKits.addedByUserId, userId));
  return {
    teams: memberships.map(({ id, name, role, yesAt }) => ({
      id,
      name,
      role,
      yesAt,
    })),
    items,
    kits,
  };
}

/** Invites past their time, deleted by the sweep. */
export async function purgeTeamInvites<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number) {
  const gone = await database
    .delete(teamInvites)
    .where(lt(teamInvites.expiresAt, new Date(now)))
    .returning({ id: teamInvites.id });
  return gone.length;
}
