/**
 * The recipe store on real SQL (workspace round, HX-F; decisions HX80 to HX84): a draft kept from a
 * job's files and made a recipe only by a yes bound to the digest of exactly what was read back; a
 * changed draft refused; a kept recipe of the same name taking the new code in place, its id kept;
 * twenty a person; a window's run claimed once and finished once, its figures numbers only; a run
 * whose replica died claimed again; "forget X" reaching the code; the export; retention; and the
 * schedule table's forecast for the warm pool. Made-up people and code.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recipeSpecSchema } from "@core/compute/recipes";
import type { RecipeFile, RecipeSpecInput } from "@core/compute/recipes";
import { automations } from "@db/schema/automations";
import { codeRecipeRuns, codeRecipes } from "@db/schema/code-recipes";
import { applySchemaWithRecipes } from "../../helpers/recipe-world";
import {
  activateRecipe,
  claimRecipeRun,
  codeRunsStartingBetween,
  finishRecipeRun,
  forgetInRecipes,
  keepRecipeDraft,
  purgeRecipes,
  recipeDigest,
  recipeDraftOf,
  recipeNamed,
  recipesForExport,
  recipesOf,
  setRecipeStatus,
  strandedRecipeRuns,
} from "@db/services/code-recipes";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-16T03:00:00.000Z");
const hourMs = 60 * 60_000;

/** The tree's migrations, then its schema and the recipe tables beyond them, as the round's one migration will. */

async function seedPerson(chat: number) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(chat),
    market: "in",
    method: "channel_sender",
    syntheticEmail: `person-${String(chat)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: String(chat),
    userId: identity.userId,
    market: "in",
  });
  return { userId: identity.userId, conversationId };
}

const statementCheck: RecipeSpecInput = {
  name: "Statement check",
  runtime: "python",
  entry: "main.py",
  inputs: [
    {
      kind: "newest_file",
      as: "statement.pdf",
      types: ["pdf"],
      label: "your card statement",
    },
  ],
  figures: [
    {
      name: "total_spend",
      label: "total spend",
      unit: "money",
      currency: "INR",
    },
  ],
  made: [{ path: "out/statement.xlsx", title: "the statement as a sheet" }],
};
const files: readonly RecipeFile[] = [
  { path: "main.py", text: "import json\nprint('ok')\n" },
  { path: "lib/parse.py", text: "def parse(path):\n    return []\n" },
];

let person: Awaited<ReturnType<typeof seedPerson>>;

beforeAll(async () => {
  await applySchemaWithRecipes(client, database);
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database.delete(codeRecipeRuns);
  await database.delete(codeRecipes);
  person = await seedPerson(Math.floor(Math.random() * 1_000_000_000));
});

async function draftOf(spec: RecipeSpecInput, code = files, at = now) {
  const draft = await keepRecipeDraft(database, {
    ...person,
    market: "in",
    subjectHash: "subject",
    spec: recipeSpecSchema.parse(spec),
    files: code,
    now: at,
  });
  if (!draft) throw new Error("No draft.");
  return draft;
}

describe("keeping a recipe", () => {
  it("is a draft until their yes, bound to the digest of what was read back", async () => {
    const draft = await draftOf(statementCheck);
    expect(draft.status).toBe("draft");
    expect(await recipesOf(database, person)).toHaveLength(0);
    const kept = await activateRecipe(database, {
      conversationId: person.conversationId,
      draftId: draft.id,
      digest: draft.digest,
      now,
    });
    expect(kept.outcome).toBe("kept");
    const [recipe] = await recipesOf(database, person);
    expect(recipe?.status).toBe("active");
    expect(recipe?.grantedDigest).toBe(draft.digest);
    expect(recipe?.files).toEqual(files);
  });

  it("refuses a yes to a digest the draft no longer has", async () => {
    const draft = await draftOf(statementCheck);
    const refused = await activateRecipe(database, {
      conversationId: person.conversationId,
      draftId: draft.id,
      digest: "0".repeat(64),
      now,
    });
    expect(refused.outcome).toBe("changed");
    // Its code changed under it after the read-back: the yes was to other code.
    await database
      .update(codeRecipes)
      .set({ files: [{ path: "main.py", text: "print('else')\n" }] })
      .where(eq(codeRecipes.id, draft.id));
    const changed = await activateRecipe(database, {
      conversationId: person.conversationId,
      draftId: draft.id,
      digest: draft.digest,
      now,
    });
    expect(changed.outcome).toBe("changed");
    expect(await recipesOf(database, person)).toHaveLength(0);
  });

  it("refuses a draft from another conversation, and one past its day", async () => {
    const draft = await draftOf(statementCheck);
    const other = await seedPerson(424_242);
    expect(
      (
        await activateRecipe(database, {
          conversationId: other.conversationId,
          draftId: draft.id,
          digest: draft.digest,
          now,
        })
      ).outcome
    ).toBe("gone");
    expect(
      (
        await activateRecipe(database, {
          conversationId: person.conversationId,
          draftId: draft.id,
          digest: draft.digest,
          now: now + 25 * hourMs,
        })
      ).outcome
    ).toBe("gone");
  });

  it("takes a new draft of the same name in place, keeping the recipe's id", async () => {
    const first = await draftOf(statementCheck);
    await activateRecipe(database, {
      conversationId: person.conversationId,
      draftId: first.id,
      digest: first.digest,
      now,
    });
    const newer = await draftOf(
      { ...statementCheck, name: "statement   CHECK" },
      [{ path: "main.py", text: "print('v2')\n" }],
      now + 1000
    );
    const kept = await activateRecipe(database, {
      conversationId: person.conversationId,
      draftId: newer.id,
      digest: newer.digest,
      now: now + 2000,
    });
    expect(kept).toMatchObject({ outcome: "kept", replaced: true });
    const all = await recipesOf(database, person);
    expect(all).toHaveLength(1);
    expect(all[0]?.id).toBe(first.id);
    expect(all[0]?.files).toEqual([{ path: "main.py", text: "print('v2')\n" }]);
    expect(all[0]?.grantedDigest).toBe(newer.digest);
    const leftover = await database
      .select()
      .from(codeRecipes)
      .where(eq(codeRecipes.status, "draft"));
    expect(leftover).toHaveLength(0);
  });

  it("keeps twenty a person, and finds one by the name they call it", async () => {
    for (let index = 0; index < 20; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as twenty yeses would.
      const draft = await draftOf({
        ...statementCheck,
        name: `check ${String(index)}`,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await activateRecipe(database, {
        conversationId: person.conversationId,
        draftId: draft.id,
        digest: draft.digest,
        now,
      });
    }
    const one = await draftOf({ ...statementCheck, name: "one too many" });
    expect(
      (
        await activateRecipe(database, {
          conversationId: person.conversationId,
          draftId: one.id,
          digest: one.digest,
          now,
        })
      ).outcome
    ).toBe("too_many");
    expect(
      (await recipeNamed(database, { ...person, name: "Check 7" }))?.name
    ).toBe("check 7");
    expect(
      await recipeDraftOf(database, { ...person, name: "one too many", now })
    ).toBeDefined();
  });
});

describe("running a recipe", () => {
  async function keptRecipe() {
    const draft = await draftOf(statementCheck);
    const kept = await activateRecipe(database, {
      conversationId: person.conversationId,
      draftId: draft.id,
      digest: draft.digest,
      now,
    });
    if (kept.outcome !== "kept") throw new Error("Not kept.");
    return kept.recipe;
  }

  it("claims a window's run once, and hands back what it came to after", async () => {
    const recipe = await keptRecipe();
    const key = `automation:a1:${String(now)}`;
    const claim = await claimRecipeRun(database, {
      recipeId: recipe.id,
      conversationId: person.conversationId,
      runKey: key,
      trigger: "automation",
      digest: recipe.digest,
      now,
      leaseMs: 5 * 60_000,
    });
    expect(claim.outcome).toBe("claimed");
    const again = await claimRecipeRun(database, {
      recipeId: recipe.id,
      conversationId: person.conversationId,
      runKey: key,
      trigger: "automation",
      digest: recipe.digest,
      now: now + 1000,
      leaseMs: 5 * 60_000,
    });
    expect(again.outcome).toBe("busy");
    if (claim.outcome !== "claimed") return;
    const finished = await finishRecipeRun(database, {
      runId: claim.run.id,
      token: claim.token,
      outcome: {
        status: "done",
        figures: { total_spend: 48_210.5 },
        made: [],
      },
      now: now + 60_000,
    });
    expect(finished?.failures).toBe(0);
    const after = await claimRecipeRun(database, {
      recipeId: recipe.id,
      conversationId: person.conversationId,
      runKey: key,
      trigger: "automation",
      digest: recipe.digest,
      now: now + 120_000,
      leaseMs: 5 * 60_000,
    });
    expect(after).toMatchObject({
      outcome: "finished",
      run: { status: "done", figures: { total_spend: 48_210.5 } },
    });
  });

  it("takes a run back from a replica that died, and counts failures toward a pause", async () => {
    const recipe = await keptRecipe();
    const claim = await claimRecipeRun(database, {
      recipeId: recipe.id,
      conversationId: person.conversationId,
      runKey: "manual:turn:call",
      trigger: "manual",
      digest: recipe.digest,
      now,
      leaseMs: 60_000,
    });
    expect(claim.outcome).toBe("claimed");
    const stranded = await strandedRecipeRuns(database, {
      now: now + 61_000,
      limit: 5,
    });
    expect(stranded.map((run) => run.runKey)).toEqual(["manual:turn:call"]);
    const retaken = await claimRecipeRun(database, {
      recipeId: recipe.id,
      conversationId: person.conversationId,
      runKey: "manual:turn:call",
      trigger: "manual",
      digest: recipe.digest,
      now: now + 61_000,
      leaseMs: 60_000,
    });
    expect(retaken.outcome).toBe("claimed");
    if (retaken.outcome !== "claimed" || claim.outcome !== "claimed") return;
    // The dead replica's lease no longer finishes it.
    expect(
      await finishRecipeRun(database, {
        runId: claim.run.id,
        token: claim.token,
        outcome: { status: "failed", failure: "timeout" },
        now: now + 62_000,
      })
    ).toBeUndefined();
    const failed = await finishRecipeRun(database, {
      runId: retaken.run.id,
      token: retaken.token,
      outcome: { status: "failed", failure: "exit_nonzero" },
      now: now + 62_000,
    });
    expect(failed).toMatchObject({
      failures: 1,
      run: { failure: "exit_nonzero", figures: {} },
    });
  });

  it("pauses, resumes and ends only a kept one of their own", async () => {
    const recipe = await keptRecipe();
    const other = await seedPerson(515_151);
    expect(
      await setRecipeStatus(database, {
        conversationId: other.conversationId,
        id: recipe.id,
        status: "paused",
        now,
      })
    ).toBeUndefined();
    expect(
      (
        await setRecipeStatus(database, {
          ...person,
          id: recipe.id,
          status: "paused",
          now,
        })
      )?.status
    ).toBe("paused");
    expect(
      (
        await setRecipeStatus(database, {
          ...person,
          id: recipe.id,
          status: "active",
          now,
        })
      )?.status
    ).toBe("active");
    await setRecipeStatus(database, {
      ...person,
      id: recipe.id,
      status: "ended",
      now,
    });
    expect(await recipesOf(database, person)).toHaveLength(0);
  });
});

describe("rights and the forecast", () => {
  it("forgets a recipe whose code names X, exports what remains, and purges by its clocks", async () => {
    const draft = await draftOf(statementCheck, [
      { path: "main.py", text: "ACCOUNT = 'Riya Kapoor savings'\n" },
    ]);
    await activateRecipe(database, {
      conversationId: person.conversationId,
      draftId: draft.id,
      digest: draft.digest,
      now,
    });
    const other = await draftOf({ ...statementCheck, name: "payouts" });
    await activateRecipe(database, {
      conversationId: person.conversationId,
      draftId: other.id,
      digest: other.digest,
      now,
    });
    const forgot = await forgetInRecipes(database, {
      userId: person.userId,
      terms: ["Riya Kapoor"],
      held: false,
      now,
    });
    expect(forgot.removed).toBe(1);
    const exported = await recipesForExport(database, [person.conversationId]);
    expect(exported.map((each) => each.name)).toEqual(["payouts"]);
    // A draft nobody said yes to goes after its day; a kept one 180 days after its last use.
    await draftOf({ ...statementCheck, name: "never kept" });
    const purged = await purgeRecipes(database, {
      now: now + 25 * hourMs,
      heldUsers: [],
    });
    expect(purged).toBe(1);
    expect(
      await purgeRecipes(database, {
        now: now + 181 * 24 * hourMs,
        heldUsers: [person.userId],
      })
    ).toBe(0);
    expect(
      await purgeRecipes(database, {
        now: now + 181 * 24 * hourMs,
        heldUsers: [],
      })
    ).toBe(1);
  });

  it("counts the code runs about to start, by market, and never whose", async () => {
    const recipe = recipeSpecSchema.parse(statementCheck);
    const digest = recipeDigest(recipe, files);
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    await database.insert(automations).values({
      conversationId: person.conversationId,
      userId: person.userId,
      market: "in",
      channel: "telegram",
      subjectHash: "subject",
      kind: "standing",
      label: "Payouts, Mondays",
      spec: {
        kind: "standing",
        trigger: { kind: "schedule", days: [1], at: "09:00" },
        read: {
          kind: "code",
          recipe: "00000000-0000-4000-8000-000000000000",
          name: "payouts",
        },
        condition: { kind: "always" },
        offer: {},
        commit: [],
        once: false,
      },
      nextRunAt: new Date(now + 10 * 60_000),
      expiresAt: new Date(now + 90 * 24 * hourMs),
    });
    expect(
      await codeRunsStartingBetween(database, {
        from: now,
        to: now + 15 * 60_000,
      })
    ).toEqual([{ market: "in", count: 1 }]);
    expect(
      await codeRunsStartingBetween(database, {
        from: now + 20 * 60_000,
        to: now + 30 * 60_000,
      })
    ).toEqual([]);
  });
});
