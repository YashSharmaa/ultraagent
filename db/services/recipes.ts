/**
 * Per-site recipes (`schema/recipes.ts`, decisions REC1 to REC6): saved from a confirmed run,
 * read per person, per market and per site, counted on every replay, stale after two replays in a
 * row that failed, and deleted when they ask. A stored recipe is checked against its schema on
 * every read, and one this code cannot read is treated as none. It takes its database handle, as
 * `live-handoffs` does.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { recipeSchema, staleAfterFailures } from "@core/browser/recipes/recipe";
import type { Recipe } from "@core/browser/recipes/recipe";
import type { AccessScope } from "@shared/identity/access-scope";
import { browserRecipes } from "../schema/recipes";
import type { AuditDatabase } from "./audit/ledger";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

const owned = (scope: AccessScope, market: string) =>
  and(
    eq(browserRecipes.workspaceId, scope.workspaceId),
    eq(browserRecipes.createdByUserId, scope.userId),
    eq(browserRecipes.market, market)
  );

/**
 * Save a recipe, or replace the one this flow had on this site, which puts it back in use: a run
 * that explored and was confirmed again is the route as it is now.
 */
export async function saveRecipe<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly market: string;
    readonly recipe: Recipe;
    readonly now: number;
  }
) {
  const { scope, market, recipe } = input;
  const at = new Date(input.now);
  const [row] = await database
    .insert(browserRecipes)
    .values({
      workspaceId: scope.workspaceId,
      createdByUserId: scope.userId,
      market,
      site: recipe.site,
      flow: recipe.flow,
      version: recipe.version,
      recipe,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoUpdate({
      target: [
        browserRecipes.workspaceId,
        browserRecipes.market,
        browserRecipes.site,
        browserRecipes.flow,
      ],
      set: {
        version: recipe.version,
        recipe,
        status: "active",
        consecutiveFailures: 0,
        updatedAt: at,
      },
      setWhere: eq(browserRecipes.createdByUserId, scope.userId),
    })
    .returning({
      id: browserRecipes.id,
      replaced: sql<boolean>`${browserRecipes.createdAt} <> ${at}`,
    });
  if (!row) throw new Error("The recipe could not be saved.");
  return row;
}

/** What one stored recipe is, for the worker and for them. Its steps only when they can be read. */
function shownOf(row: typeof browserRecipes.$inferSelect) {
  return {
    id: row.id,
    site: row.site,
    flow: row.flow,
    status: row.status,
    successes: row.successes,
    consecutiveFailures: row.consecutiveFailures,
    lastUsedAt: row.lastUsedAt,
    recipe: recipeSchema.safeParse(row.recipe).data,
  };
}

/** Their recipes on one site in this market, stale ones included, so the worker knows why. */
export async function recipesForSite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  scope: AccessScope,
  market: string,
  site: string
) {
  const rows = await database
    .select()
    .from(browserRecipes)
    .where(and(owned(scope, market), eq(browserRecipes.site, site)))
    .orderBy(asc(browserRecipes.flow));
  return rows.map(shownOf);
}

/** Every recipe they have in this market, for them to see and delete in chat. */
export async function recipesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, scope: AccessScope, market: string) {
  const rows = await database
    .select()
    .from(browserRecipes)
    .where(owned(scope, market))
    .orderBy(asc(browserRecipes.site), asc(browserRecipes.flow));
  return rows.map(shownOf);
}

/**
 * One replay's outcome. A replay that went through clears the count of failures in a row, and
 * the second failure in a row makes the recipe stale, so the next run explores instead.
 */
export async function noteReplay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly ok: boolean;
    readonly now: number;
  }
) {
  const failures = sql`${browserRecipes.consecutiveFailures} + 1`;
  const [row] = await database
    .update(browserRecipes)
    .set(
      input.ok
        ? {
            successes: sql`${browserRecipes.successes} + 1`,
            consecutiveFailures: 0,
            lastUsedAt: new Date(input.now),
          }
        : {
            failures: sql`${browserRecipes.failures} + 1`,
            consecutiveFailures: failures,
            status: sql`case when ${failures} >= ${staleAfterFailures} then 'stale' else ${browserRecipes.status} end`,
            lastUsedAt: new Date(input.now),
          }
    )
    .where(
      and(
        eq(browserRecipes.id, input.id),
        eq(browserRecipes.workspaceId, input.scope.workspaceId),
        eq(browserRecipes.createdByUserId, input.scope.userId)
      )
    )
    .returning({
      status: browserRecipes.status,
      consecutiveFailures: browserRecipes.consecutiveFailures,
    });
  return row;
}

/**
 * Delete their recipes in this market: one flow on one site, every flow on one site, or all of
 * them. Says which went, so each can be on the ledger.
 */
export async function deleteRecipes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly market: string;
    readonly site?: string | undefined;
    readonly flow?: string | undefined;
  }
) {
  return database
    .delete(browserRecipes)
    .where(
      and(
        owned(input.scope, input.market),
        input.site === undefined
          ? undefined
          : eq(browserRecipes.site, input.site),
        input.flow === undefined
          ? undefined
          : eq(browserRecipes.flow, input.flow)
      )
    )
    .returning({
      id: browserRecipes.id,
      site: browserRecipes.site,
      flow: browserRecipes.flow,
    });
}
