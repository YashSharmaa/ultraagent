/**
 * Recipes on real SQL with the real migrations (decisions REC1 and REC5): saved per person, per
 * market and per site, replaced by a run confirmed again, stale after two failed replays in a row
 * and back in use once saved again, deleted when they ask, read back only in a format this code
 * reads, and gone with their workspace membership on erasure.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Recipe } from "@core/browser/recipes/recipe";
import { browserRecipes } from "@db/schema/recipes";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { user } from "@db/schema/auth";
import {
  deleteRecipes,
  noteReplay,
  recipesForSite,
  recipesOf,
  saveRecipe,
} from "@db/services/recipes";
import { readWhatWeHold } from "@db/services/rights";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");
const scope = { userId: "someone", workspaceId: "w1" };
const other = { userId: "another", workspaceId: "w2" };

const recipe = (flow = "book_table", site = "book.example"): Recipe => ({
  version: 1,
  site,
  flow,
  start: `http://${site}/`,
  steps: [
    {
      kind: "click",
      at: { role: "button", name: "Find a table", nth: 0 },
      commit: false,
      expect: { navigates: true, path: "/slots" },
    },
  ],
  slots: [],
});

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(browserRecipes);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
  for (const one of [scope, other]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two rows, in order, for the foreign keys.
    await database.insert(user).values({
      id: one.userId,
      name: "n",
      email: `${one.userId}@channel.invalid`,
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await database.insert(workspaces).values({ id: one.workspaceId });
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await database.insert(workspaceMemberships).values({
      workspaceId: one.workspaceId,
      userId: one.userId,
      role: "owner",
    });
  }
});

afterAll(async () => {
  await client.close();
});

describe("a recipe", () => {
  it("is theirs, in one market, on one site", async () => {
    await saveRecipe(database, { scope, market: "us", recipe: recipe(), now });
    await saveRecipe(database, {
      scope,
      market: "us",
      recipe: recipe("check_hours", "other.example"),
      now,
    });
    expect(
      (await recipesForSite(database, scope, "us", "book.example")).map(
        ({ flow, status }) => [flow, status]
      )
    ).toEqual([["book_table", "active"]]);
    expect(await recipesForSite(database, scope, "au", "book.example")).toEqual(
      []
    );
    expect(await recipesOf(database, other, "us")).toEqual([]);
    expect((await recipesOf(database, scope, "us")).length).toBe(2);
  });

  it("is named by host and flow in what we hold, for its owner only (F42)", async () => {
    await saveRecipe(database, { scope, market: "us", recipe: recipe(), now });
    await saveRecipe(database, {
      scope,
      market: "au",
      recipe: recipe("check_hours", "other.example"),
      now,
    });
    const held = await readWhatWeHold(database, {
      ...scope,
      subjectHash: "s",
    });
    expect(held.siteRecipes).toEqual([
      { site: "book.example", flow: "book_table" },
      { site: "other.example", flow: "check_hours" },
    ]);
    const theirs = await readWhatWeHold(database, {
      ...other,
      subjectHash: "t",
    });
    expect(theirs.siteRecipes).toEqual([]);
  });

  it("goes stale after two failed replays in a row, and is back in use once saved again", async () => {
    const { id } = await saveRecipe(database, {
      scope,
      market: "us",
      recipe: recipe(),
      now,
    });
    expect(await noteReplay(database, { scope, id, ok: false, now })).toEqual({
      status: "active",
      consecutiveFailures: 1,
    });
    // One that goes through in between clears the count.
    expect(await noteReplay(database, { scope, id, ok: true, now })).toEqual({
      status: "active",
      consecutiveFailures: 0,
    });
    await noteReplay(database, { scope, id, ok: false, now });
    expect(await noteReplay(database, { scope, id, ok: false, now })).toEqual({
      status: "stale",
      consecutiveFailures: 2,
    });
    // Another person cannot count against it.
    expect(
      await noteReplay(database, { scope: other, id, ok: false, now })
    ).toBeUndefined();
    const saved = await saveRecipe(database, {
      scope,
      market: "us",
      recipe: recipe(),
      now: now + 1000,
    });
    expect(saved).toEqual({ id, replaced: true });
    const [row] = await recipesForSite(database, scope, "us", "book.example");
    expect(row).toMatchObject({
      status: "active",
      consecutiveFailures: 0,
      successes: 1,
    });
  });

  it("is deleted when they ask, by flow, by site or all", async () => {
    await saveRecipe(database, { scope, market: "us", recipe: recipe(), now });
    await saveRecipe(database, {
      scope,
      market: "us",
      recipe: recipe("cancel_table"),
      now,
    });
    await saveRecipe(database, {
      scope,
      market: "us",
      recipe: recipe("check_hours", "other.example"),
      now,
    });
    await saveRecipe(database, {
      scope: other,
      market: "us",
      recipe: recipe(),
      now,
    });
    expect(
      (
        await deleteRecipes(database, {
          scope,
          market: "us",
          site: "book.example",
          flow: "cancel_table",
        })
      ).map(({ flow }) => flow)
    ).toEqual(["cancel_table"]);
    expect(
      (await deleteRecipes(database, { scope, market: "us" })).length
    ).toBe(2);
    expect((await recipesOf(database, other, "us")).length).toBe(1);
  });

  it("is read back only in a format this code reads", async () => {
    const { id } = await saveRecipe(database, {
      scope,
      market: "us",
      recipe: recipe(),
      now,
    });
    await database
      .update(browserRecipes)
      .set({ recipe: { version: 9, steps: [{ kind: "script" }] } })
      .where(eq(browserRecipes.id, id));
    const [row] = await recipesForSite(database, scope, "us", "book.example");
    expect(row?.recipe).toBeUndefined();
  });

  it("refuses a flow name that is not plain words, in the database itself", async () => {
    const failure = await database
      .insert(browserRecipes)
      .values({
        workspaceId: scope.workspaceId,
        createdByUserId: scope.userId,
        market: "us",
        site: "book.example",
        flow: "Book it now!",
        version: 1,
        recipe: {},
      })
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(
      String(z.object({ cause: z.unknown() }).parse(failure).cause)
    ).toContain("browser_recipes_flow_check");
  });

  it("goes with them when their membership goes", async () => {
    await saveRecipe(database, { scope, market: "us", recipe: recipe(), now });
    await database
      .delete(workspaceMemberships)
      .where(eq(workspaceMemberships.userId, scope.userId));
    expect(await recipesOf(database, scope, "us")).toEqual([]);
  });
});
