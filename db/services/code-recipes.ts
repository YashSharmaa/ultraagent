/**
 * Recipes and their runs, on any replica (workspace round, HX-F; decisions HX80 to HX89). A spec and
 * its files are checked against their schemas on every read, and a row this code cannot read is
 * never run. Keeping one is two steps: a code job keeps a draft from the files its machine holds,
 * and their yes to the draft's read-back makes it a recipe (`activateRecipe`), bound to the hash of
 * exactly what they saw. A run is claimed by its key, so a window's run happens once however often
 * it is tried, and a lease whose replica died frees it for the next sweep. Twenty kept recipes a
 * person. Nothing here holds words a run printed: only numbers and the ids of what it made.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT, PgUpdateSetSource } from "drizzle-orm/pg-core";
import {
  recipeFilesSchema,
  recipeGrantMaterial,
  recipeLimits,
  recipeNameKey,
  recipeSpecSchema,
} from "@core/compute/recipes";
import type {
  RecipeFile,
  RecipeRunFailure,
  RecipeSpec,
} from "@core/compute/recipes";
import { jsonMentionsTerms, mentionsTerms } from "@core/memory/edits";
import { z } from "zod";
import { automations } from "../schema/automations";
import {
  codeRecipeRunFiles,
  codeRecipeRuns,
  codeRecipes,
} from "../schema/code-recipes";
import { madeFiles } from "../schema/files";
import type { MessagingDatabase } from "./messaging";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = MessagingDatabase<TQuery, TSchema>;

type RecipeRow = typeof codeRecipes.$inferSelect;
type RunRow = typeof codeRecipeRuns.$inferSelect;

const dayMs = 24 * 60 * 60_000;
const hourMs = 60 * 60_000;
/** Runs kept this long; an ended recipe goes at once. */
const runsKeptMs = 30 * dayMs;

/** The hash a yes binds: everything the spec says and every file's code. */
export function recipeDigest(spec: RecipeSpec, files: readonly RecipeFile[]) {
  return createHash("sha256")
    .update(recipeGrantMaterial(spec, files))
    .digest("hex");
}

/** A row as code reads it, or nothing when its spec or files are in a shape this does not know. */
function parseRecipe(row: RecipeRow) {
  const spec = recipeSpecSchema.safeParse(row.spec);
  const files = recipeFilesSchema.safeParse(row.files);
  if (!spec.success || !files.success) return undefined;
  return { ...row, spec: spec.data, files: files.data };
}
export type Recipe = NonNullable<ReturnType<typeof parseRecipe>>;

const madeSchema = z.array(
  z.object({
    id: z.uuid(),
    title: z.string(),
    kind: z.enum(["file", "page"]),
  })
);
export type RecipeMade = z.infer<typeof madeSchema>[number];

function parseRun(row: RunRow) {
  const figures = z.record(z.string(), z.number()).safeParse(row.figures);
  const made = madeSchema.safeParse(row.made);
  return {
    ...row,
    figures: figures.success ? figures.data : {},
    made: made.success ? made.data : [],
  };
}
export type RecipeRun = ReturnType<typeof parseRun>;

const kept = ["active", "paused"] as const;

// Keeping one -------------------------------------------------------------------------------------

/**
 * A draft from a code job's files, waiting a day for their yes. An older draft of the same name in
 * the same conversation goes, so the newest job's code is the one asked about.
 */
export async function keepRecipeDraft<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly market: string;
    readonly subjectHash: string;
    readonly taskId?: string | undefined;
    readonly spec: RecipeSpec;
    readonly files: readonly RecipeFile[];
    readonly now: number;
  }
) {
  const nameKey = recipeNameKey(input.spec.name);
  const digest = recipeDigest(input.spec, input.files);
  return database.transaction(async (tx) => {
    await tx
      .delete(codeRecipes)
      .where(
        and(
          eq(codeRecipes.conversationId, input.conversationId),
          eq(codeRecipes.nameKey, nameKey),
          eq(codeRecipes.status, "draft")
        )
      );
    const [row] = await tx
      .insert(codeRecipes)
      .values({
        conversationId: input.conversationId,
        userId: input.userId,
        market: input.market,
        subjectHash: input.subjectHash,
        name: input.spec.name,
        nameKey,
        spec: input.spec,
        files: input.files,
        taskId: input.taskId,
        status: "draft",
        digest,
        expiresAt: new Date(input.now + recipeLimits.draftHours * hourMs),
        createdAt: new Date(input.now),
        updatedAt: new Date(input.now),
      })
      .returning();
    return row ? parseRecipe(row) : undefined;
  });
}

/** A draft of theirs still waiting, by its id, or the newest of that name. */
export async function recipeDraftOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly id?: string | undefined;
    readonly name?: string | undefined;
    readonly now: number;
  }
) {
  const rows = await database
    .select()
    .from(codeRecipes)
    .where(
      and(
        eq(codeRecipes.conversationId, input.conversationId),
        eq(codeRecipes.status, "draft"),
        gte(codeRecipes.expiresAt, new Date(input.now)),
        input.id === undefined ? undefined : eq(codeRecipes.id, input.id),
        input.name === undefined
          ? undefined
          : eq(codeRecipes.nameKey, recipeNameKey(input.name))
      )
    )
    .orderBy(desc(codeRecipes.createdAt))
    .limit(1);
  const [row] = rows;
  return row ? parseRecipe(row) : undefined;
}

export type ActivateOutcome =
  | {
      readonly outcome: "kept";
      readonly recipe: Recipe;
      readonly replaced: boolean;
    }
  | { readonly outcome: "gone" }
  | { readonly outcome: "changed" }
  | { readonly outcome: "too_many" };

/**
 * Their yes to a draft, bound to the digest the read-back they saw was built from: a draft whose
 * code or spec changed since is refused. A kept recipe of the same name takes the draft's code in
 * place, keeping its id, so automations that run it carry on with what they just agreed to.
 */
export async function activateRecipe<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly draftId: string;
    readonly digest: string;
    readonly now: number;
  }
): Promise<ActivateOutcome> {
  return database.transaction(async (tx) => {
    const [draftRow] = await tx
      .select()
      .from(codeRecipes)
      .where(
        and(
          eq(codeRecipes.id, input.draftId),
          eq(codeRecipes.conversationId, input.conversationId),
          eq(codeRecipes.status, "draft"),
          gte(codeRecipes.expiresAt, new Date(input.now))
        )
      )
      .for("update")
      .limit(1);
    const draft = draftRow ? parseRecipe(draftRow) : undefined;
    if (!draft) return { outcome: "gone" as const };
    if (
      recipeDigest(draft.spec, draft.files) !== input.digest ||
      draft.digest !== input.digest
    ) {
      return { outcome: "changed" as const };
    }
    // One person's kept recipes, counted under a lock on them, so two yeses can't pass twenty.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`code-recipes:${draft.userId}`}))`
    );
    const at = new Date(input.now);
    const expiresAt = new Date(input.now + recipeLimits.idleDays * dayMs);
    const [same] = await tx
      .select()
      .from(codeRecipes)
      .where(
        and(
          eq(codeRecipes.conversationId, input.conversationId),
          eq(codeRecipes.nameKey, draft.nameKey),
          inArray(codeRecipes.status, [...kept])
        )
      )
      .limit(1);
    if (same) {
      const [updated] = await tx
        .update(codeRecipes)
        .set({
          name: draft.name,
          spec: draft.spec,
          files: draft.files,
          taskId: draft.taskId,
          digest: input.digest,
          grantedDigest: input.digest,
          grantedAt: at,
          status: "active",
          failures: 0,
          expiresAt,
          updatedAt: at,
        })
        .where(eq(codeRecipes.id, same.id))
        .returning();
      await tx.delete(codeRecipes).where(eq(codeRecipes.id, draft.id));
      const recipe = updated ? parseRecipe(updated) : undefined;
      return recipe
        ? { outcome: "kept" as const, recipe, replaced: true }
        : { outcome: "gone" as const };
    }
    const [{ count } = { count: 0 }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(codeRecipes)
      .where(
        and(
          eq(codeRecipes.userId, draft.userId),
          inArray(codeRecipes.status, [...kept])
        )
      );
    if (count >= recipeLimits.perPerson)
      return { outcome: "too_many" as const };
    const [updated] = await tx
      .update(codeRecipes)
      .set({
        status: "active",
        grantedDigest: input.digest,
        grantedAt: at,
        expiresAt,
        updatedAt: at,
      })
      .where(eq(codeRecipes.id, draft.id))
      .returning();
    const recipe = updated ? parseRecipe(updated) : undefined;
    return recipe
      ? { outcome: "kept" as const, recipe, replaced: false }
      : { outcome: "gone" as const };
  });
}

// Finding one -----------------------------------------------------------------------------------

/** Their kept recipes in a conversation, newest used first. */
export async function recipesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly conversationId: string }
) {
  const rows = await database
    .select()
    .from(codeRecipes)
    .where(
      and(
        eq(codeRecipes.conversationId, input.conversationId),
        inArray(codeRecipes.status, [...kept])
      )
    )
    .orderBy(desc(codeRecipes.updatedAt))
    .limit(recipeLimits.perPerson);
  return rows.flatMap((row) => {
    const recipe = parseRecipe(row);
    return recipe ? [recipe] : [];
  });
}

/** A kept recipe by the name they call it: exactly, else the one whose name holds their words. */
export async function recipeNamed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly name: string }
) {
  const all = await recipesOf(database, input);
  const wanted = recipeNameKey(input.name);
  return (
    all.find((recipe) => recipe.nameKey === wanted) ??
    all.find(
      (recipe) =>
        recipe.nameKey.includes(wanted) || wanted.includes(recipe.nameKey)
    )
  );
}

/** A kept recipe by its id, only in its own conversation when one is named. */
export async function recipeById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly conversationId?: string | undefined }
) {
  const [row] = await database
    .select()
    .from(codeRecipes)
    .where(
      and(
        eq(codeRecipes.id, input.id),
        input.conversationId === undefined
          ? undefined
          : eq(codeRecipes.conversationId, input.conversationId)
      )
    )
    .limit(1);
  return row ? parseRecipe(row) : undefined;
}

/** Pause, resume or end one of theirs. Ending is for good; its runs go with retention. */
export async function setRecipeStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly id: string;
    readonly status: "active" | "paused" | "ended";
    readonly now: number;
  }
) {
  const change: PgUpdateSetSource<typeof codeRecipes> = {
    status: input.status,
    updatedAt: new Date(input.now),
  };
  // Resumed, it starts again with no failures counted against it.
  if (input.status === "active") change.failures = 0;
  const [row] = await database
    .update(codeRecipes)
    .set(change)
    .where(
      and(
        eq(codeRecipes.id, input.id),
        eq(codeRecipes.conversationId, input.conversationId),
        inArray(codeRecipes.status, [...kept])
      )
    )
    .returning();
  return row ? parseRecipe(row) : undefined;
}

// Running one -------------------------------------------------------------------------------------

export type RunClaim =
  /** Ours to run, under this lease. */
  | {
      readonly outcome: "claimed";
      readonly run: RecipeRun;
      readonly token: string;
    }
  /** Already run under this key: what it came to. */
  | { readonly outcome: "finished"; readonly run: RecipeRun }
  /** Another replica holds it now. */
  | { readonly outcome: "busy" };

/**
 * Claims the run a key names: a new row, or one whose lease ran out (its replica died). A key that
 * already finished hands back what it came to, so a window's run happens once.
 */
export async function claimRecipeRun<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly recipeId: string;
    readonly conversationId: string;
    readonly runKey: string;
    readonly trigger: RunRow["trigger"];
    readonly digest: string;
    readonly now: number;
    readonly leaseMs: number;
  }
): Promise<RunClaim> {
  const token = randomUUID();
  const now = new Date(input.now);
  const leaseUntil = new Date(input.now + input.leaseMs);
  const [inserted] = await database
    .insert(codeRecipeRuns)
    .values({
      recipeId: input.recipeId,
      conversationId: input.conversationId,
      runKey: input.runKey,
      trigger: input.trigger,
      status: "running",
      digest: input.digest,
      leaseToken: token,
      leaseUntil,
      startedAt: now,
      createdAt: now,
    })
    .onConflictDoNothing({ target: codeRecipeRuns.runKey })
    .returning();
  if (inserted) return { outcome: "claimed", run: parseRun(inserted), token };
  const [existing] = await database
    .select()
    .from(codeRecipeRuns)
    .where(eq(codeRecipeRuns.runKey, input.runKey))
    .limit(1);
  if (!existing) return { outcome: "busy" };
  if (existing.status === "done" || existing.status === "failed") {
    return { outcome: "finished", run: parseRun(existing) };
  }
  const [taken] = await database
    .update(codeRecipeRuns)
    .set({
      status: "running",
      leaseToken: token,
      leaseUntil,
      startedAt: now,
      digest: input.digest,
    })
    .where(
      and(
        eq(codeRecipeRuns.id, existing.id),
        inArray(codeRecipeRuns.status, ["queued", "running"]),
        or(
          isNull(codeRecipeRuns.leaseUntil),
          lt(codeRecipeRuns.leaseUntil, now)
        )
      )
    )
    .returning();
  return taken
    ? { outcome: "claimed", run: parseRun(taken), token }
    : { outcome: "busy" };
}

/**
 * A run's end, by the lease that ran it: what it handed back, and the recipe's counters. A run
 * that failed counts toward its pause; one that worked clears that and keeps it 180 days more.
 */
export async function finishRecipeRun<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly runId: string;
    readonly token: string;
    readonly outcome:
      | {
          readonly status: "done";
          readonly figures: Readonly<Record<string, number>>;
          readonly made: readonly RecipeMade[];
        }
      | { readonly status: "failed"; readonly failure: RecipeRunFailure };
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  return database.transaction(async (tx) => {
    const [run] = await tx
      .update(codeRecipeRuns)
      .set({
        status: input.outcome.status,
        failure:
          input.outcome.status === "failed" ? input.outcome.failure : null,
        figures: input.outcome.status === "done" ? input.outcome.figures : {},
        made: input.outcome.status === "done" ? input.outcome.made : [],
        leaseToken: null,
        leaseUntil: null,
        endedAt: at,
      })
      .where(
        and(
          eq(codeRecipeRuns.id, input.runId),
          eq(codeRecipeRuns.leaseToken, input.token)
        )
      )
      .returning();
    if (!run) return undefined;
    const [recipe] = await tx
      .update(codeRecipes)
      .set({
        runs: sql`${codeRecipes.runs} + 1`,
        failures:
          input.outcome.status === "done"
            ? 0
            : sql`${codeRecipes.failures} + 1`,
        lastRunAt: at,
        expiresAt: new Date(input.now + recipeLimits.idleDays * dayMs),
        updatedAt: at,
      })
      .where(eq(codeRecipes.id, run.recipeId))
      .returning({ failures: codeRecipes.failures });
    return { run: parseRun(run), failures: recipe?.failures ?? 0 };
  });
}

/** Runs a replica started and never finished, whose lease ran out: the sweep runs them again. */
export async function strandedRecipeRuns<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly now: number; readonly limit: number }
) {
  const rows = await database
    .select()
    .from(codeRecipeRuns)
    .where(
      and(
        inArray(codeRecipeRuns.status, ["queued", "running"]),
        or(
          isNull(codeRecipeRuns.leaseUntil),
          lt(codeRecipeRuns.leaseUntil, new Date(input.now))
        ),
        // Only a run asked for by hand or by a routine is picked up here: an automation's is
        // started again by its own claim, inside its window.
        inArray(codeRecipeRuns.trigger, ["manual", "routine"])
      )
    )
    .orderBy(asc(codeRecipeRuns.createdAt))
    .limit(input.limit);
  return rows.map(parseRun);
}

/** A recipe's runs, newest first, for its card and for "what did my recipe find". */
export async function recipeRunsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly recipeId: string; readonly limit?: number | undefined }
) {
  const rows = await database
    .select()
    .from(codeRecipeRuns)
    .where(eq(codeRecipeRuns.recipeId, input.recipeId))
    .orderBy(desc(codeRecipeRuns.createdAt))
    .limit(input.limit ?? recipeLimits.runsKept);
  return rows.map(parseRun);
}

/** A run by its id, in its own conversation. */
export async function recipeRunById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly conversationId: string }
) {
  const [row] = await database
    .select()
    .from(codeRecipeRuns)
    .where(
      and(
        eq(codeRecipeRuns.id, input.id),
        eq(codeRecipeRuns.conversationId, input.conversationId)
      )
    )
    .limit(1);
  return row ? parseRun(row) : undefined;
}

// A recipe's page, kept fresh -------------------------------------------------------------------

/**
 * A recipe's page, drawn again in place: the same row, so its owner's link and any share link they
 * made keep opening it, with the newest run's figures (WS-31's "update it"). Only a page of theirs
 * that is still live and not forgotten; its days are not extended, so a page lasts as any made page
 * does. The blob it replaced, for the caller to delete, or undefined when there was none to update.
 */
export async function replaceRecipePage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly pageId: string;
    readonly conversationId: string;
    readonly blobKey: string;
    readonly bytes: number;
    readonly title: string;
    readonly checkedAt: number;
    readonly now: number;
  }
) {
  return database.transaction(async (tx) => {
    const [before] = await tx
      .select({ blobKey: madeFiles.blobKey })
      .from(madeFiles)
      .where(
        and(
          eq(madeFiles.id, input.pageId),
          eq(madeFiles.conversationId, input.conversationId),
          eq(madeFiles.kind, "page"),
          isNull(madeFiles.forgottenAt),
          gte(madeFiles.expiresAt, new Date(input.now))
        )
      )
      .for("update")
      .limit(1);
    if (!before) return undefined;
    await tx
      .update(madeFiles)
      .set({
        blobKey: input.blobKey,
        bytes: input.bytes,
        title: input.title,
        page: { checkedAt: input.checkedAt, sources: [] },
      })
      .where(eq(madeFiles.id, input.pageId));
    return { replaced: before.blobKey };
  });
}

/** A run's made files and page by their ids, in their own conversation, still live, in order. */
export async function recipeMadeRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly ids: readonly string[];
    readonly now: number;
  }
) {
  if (input.ids.length === 0) return [];
  const rows = await database
    .select()
    .from(madeFiles)
    .where(
      and(
        inArray(madeFiles.id, [...input.ids]),
        eq(madeFiles.conversationId, input.conversationId),
        isNull(madeFiles.forgottenAt),
        gte(madeFiles.expiresAt, new Date(input.now))
      )
    );
  return input.ids.flatMap((id) => rows.filter((row) => row.id === id));
}

// Which of their kept files each run read (SF24) ------------------------------------------------

/**
 * That this run reads this kept file of its own conversation now, written before a byte of it goes
 * into the run's machine (`recipeBringer`). The first time stands.
 */
export async function noteRecipeRunFile<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly runId: string;
    readonly conversationId: string;
    readonly folder: string;
    readonly at: number;
  }
) {
  await database
    .insert(codeRecipeRunFiles)
    .values({
      runId: input.runId,
      conversationId: input.conversationId,
      folder: input.folder,
      receivedAt: new Date(input.at),
    })
    .onConflictDoNothing();
}

/**
 * A forget reaching the recipe runs of this market that read any of these kept files (SF24): a run
 * still queued or running ends now as failed (`input_missing`, its file is gone), with no figure and
 * nothing made kept, and its lease taken, so its own finish finds it ended and keeps nothing; a run
 * that finished gives up its figures and the list of what it made, which come back for the caller to
 * end. Then the record's rows of these files go. The run's row stays, with no number of theirs.
 * Under a legal hold only the stop happens.
 */
export async function forgetRecipeRunsHolding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly folders: readonly string[];
    readonly market: string;
    readonly now: number;
    /** Under a legal hold: a run still going stops, and what finished runs made is left as it is. */
    readonly held?: boolean | undefined;
  }
) {
  if (input.folders.length === 0) return { stopped: 0, made: [] };
  const holding = database
    .selectDistinct({ id: codeRecipeRunFiles.runId })
    .from(codeRecipeRunFiles)
    .innerJoin(codeRecipeRuns, eq(codeRecipeRuns.id, codeRecipeRunFiles.runId))
    .innerJoin(codeRecipes, eq(codeRecipes.id, codeRecipeRuns.recipeId))
    .where(
      and(
        inArray(codeRecipeRunFiles.folder, [...input.folders]),
        eq(codeRecipes.market, input.market)
      )
    );
  const at = new Date(input.now);
  return database.transaction(async (tx) => {
    const stopped = await tx
      .update(codeRecipeRuns)
      .set({
        status: "failed",
        failure: "input_missing",
        figures: {},
        made: [],
        leaseToken: null,
        leaseUntil: null,
        endedAt: at,
      })
      .where(
        and(
          inArray(codeRecipeRuns.id, holding),
          inArray(codeRecipeRuns.status, ["queued", "running"])
        )
      )
      .returning({ id: codeRecipeRuns.id });
    if (input.held === true) return { stopped: stopped.length, made: [] };
    const finished = await tx
      .select()
      .from(codeRecipeRuns)
      .where(inArray(codeRecipeRuns.id, holding))
      .for("update");
    const made = finished.flatMap((row) => {
      const run = parseRun(row);
      return run.made.map((each) => ({
        id: each.id,
        conversationId: run.conversationId,
      }));
    });
    if (finished.length > 0) {
      await tx
        .update(codeRecipeRuns)
        .set({ figures: {}, made: [] })
        .where(
          inArray(
            codeRecipeRuns.id,
            finished.map((row) => row.id)
          )
        );
    }
    await tx
      .delete(codeRecipeRunFiles)
      .where(inArray(codeRecipeRunFiles.folder, [...input.folders]));
    return { stopped: stopped.length, made };
  });
}

/** Whether a forget ended this run while it ran (SF24): its file went, so it keeps nothing. */
export async function recipeRunForgotten<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, runId: string) {
  const [row] = await database
    .select({ status: codeRecipeRuns.status, failure: codeRecipeRuns.failure })
    .from(codeRecipeRuns)
    .where(eq(codeRecipeRuns.id, runId))
    .limit(1);
  return row?.status === "failed" && row.failure === "input_missing";
}

// What the schedule table says is coming (SR17) -------------------------------------------------

/**
 * How many scheduled code runs start between two moments, by market: the warm pool's forecast,
 * read from the automations that run a recipe (SR17's "pre-warm from the schedule table"). Counts
 * only, never whose.
 */
export async function codeRunsStartingBetween<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly from: number; readonly to: number }
) {
  const rows = await database
    .select({
      market: automations.market,
      count: sql<number>`count(*)::int`,
    })
    .from(automations)
    .where(
      and(
        eq(automations.status, "active"),
        gte(automations.nextRunAt, new Date(input.from)),
        lte(automations.nextRunAt, new Date(input.to)),
        sql`${automations.spec} -> 'read' ->> 'kind' = 'code'`
      )
    )
    .groupBy(automations.market);
  return rows;
}

// Rights: forgetting, export and retention ------------------------------------------------------

function likePattern(term: string) {
  return `%${term.replace(/[\\%_]/gu, "\\$&").replaceAll(/\s+/gu, "%")}%`;
}

/**
 * "Forget X" reaches their recipes (forgetting reaches every copy): each whose name, labels or code
 * names X goes, its runs with it; under a legal hold it is only ended. How many, never their names,
 * which would say X again.
 */
export async function forgetInRecipes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly terms: readonly string[];
    readonly held: boolean;
    readonly now: number;
  }
) {
  if (input.terms.length === 0) return { ended: 0, removed: 0 };
  const candidates = await database
    .select({
      id: codeRecipes.id,
      name: codeRecipes.name,
      spec: codeRecipes.spec,
      files: codeRecipes.files,
    })
    .from(codeRecipes)
    .where(
      and(
        eq(codeRecipes.userId, input.userId),
        or(
          ...input.terms.map((term) =>
            or(
              sql`${codeRecipes.name} ILIKE ${likePattern(term)}`,
              sql`${codeRecipes.spec}::text ILIKE ${likePattern(term)}`,
              sql`${codeRecipes.files}::text ILIKE ${likePattern(term)}`
            )
          )
        )
      )
    );
  const about = candidates.filter(
    (row) =>
      mentionsTerms(row.name, input.terms) ||
      jsonMentionsTerms(JSON.stringify(row.spec), input.terms) ||
      jsonMentionsTerms(JSON.stringify(row.files), input.terms)
  );
  if (about.length === 0) return { ended: 0, removed: 0 };
  const ids = about.map(({ id }) => id);
  const ended = await database
    .update(codeRecipes)
    .set({ status: "ended", updatedAt: new Date(input.now) })
    .where(and(inArray(codeRecipes.id, ids), ne(codeRecipes.status, "ended")))
    .returning({ id: codeRecipes.id });
  if (input.held) return { ended: ended.length, removed: 0, ids };
  const removed = await database
    .delete(codeRecipes)
    .where(inArray(codeRecipes.id, ids))
    .returning({ id: codeRecipes.id });
  return { ended: ended.length, removed: removed.length, ids };
}

/** What an export carries of theirs: each recipe, its code, and its runs' figures. */
export async function recipesForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationIds: readonly string[]) {
  if (conversationIds.length === 0) return [];
  const rows = await database
    .select()
    .from(codeRecipes)
    .where(inArray(codeRecipes.conversationId, [...conversationIds]))
    .orderBy(asc(codeRecipes.createdAt));
  const runs =
    rows.length === 0
      ? []
      : await database
          .select()
          .from(codeRecipeRuns)
          .where(
            inArray(
              codeRecipeRuns.recipeId,
              rows.map(({ id }) => id)
            )
          )
          .orderBy(desc(codeRecipeRuns.createdAt));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status,
    spec: row.spec,
    files: row.files,
    createdAt: row.createdAt.toISOString(),
    grantedAt: row.grantedAt?.toISOString() ?? null,
    runs: runs
      .filter((run) => run.recipeId === row.id)
      .slice(0, recipeLimits.runsKept)
      .map((run) => ({
        at: run.createdAt.toISOString(),
        trigger: run.trigger,
        status: run.status,
        failure: run.failure,
        figures: run.figures,
      })),
  }));
}

/**
 * Retention: drafts past their day, ended recipes, recipes past their 180 days, and runs past 30
 * days, except a person's under a legal hold. How many went.
 */
export async function purgeRecipes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly now: number; readonly heldUsers: readonly string[] }
) {
  const at = new Date(input.now);
  const held = input.heldUsers.length === 0 ? undefined : [...input.heldUsers];
  const runs = await database
    .delete(codeRecipeRuns)
    .where(
      and(
        lt(codeRecipeRuns.createdAt, new Date(input.now - runsKeptMs)),
        held === undefined
          ? undefined
          : notInArray(
              codeRecipeRuns.recipeId,
              database
                .select({ id: codeRecipes.id })
                .from(codeRecipes)
                .where(inArray(codeRecipes.userId, held))
            )
      )
    )
    .returning({ id: codeRecipeRuns.id });
  const recipes = await database
    .delete(codeRecipes)
    .where(
      and(
        or(eq(codeRecipes.status, "ended"), lt(codeRecipes.expiresAt, at)),
        held === undefined ? undefined : notInArray(codeRecipes.userId, held)
      )
    )
    .returning({ id: codeRecipes.id });
  return runs.length + recipes.length;
}
