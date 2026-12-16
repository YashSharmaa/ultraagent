/**
 * The worker's saved routes end to end through its real tools (wave 3c M, decisions REC1 to REC6),
 * on a fake three-page booking site: a run explored with `browser_act` and confirmed through its
 * one bound press is saved by `site_recipe`, with nothing of the person in it; a later run replays
 * it with other values, asking the decision model nothing, and stops before the press that
 * commits them, which then goes only through `browser_act`'s gate, with a fresh yes. Two failed
 * replays make it stale, and the next run is told to explore. It is off where the market is.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { db } from "@db";
import type { AccessScope } from "@shared/identity/access-scope";
import { z } from "zod";
import type {
  ActOutcome,
  BrowserPort,
  ElementTarget,
  PageAction,
  PageSnapshot,
} from "@core/ports/browser";
import type { Recipe } from "@core/browser/recipes/recipe";
import type * as EveContext from "eve/context";
import { toolContextFor } from "@tests/helpers/tool-context";

// The real registry on its deployed seeds, as a server with no rows reads it: a turn's questions
// are worded as production words them (decision PRG80).
vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: {
      readonly turnKey?: string | undefined;
      readonly market: string;
      readonly population?: string | undefined;
    }) =>
      seedRegistry.forTurn(turn.turnKey, {
        market: turn.market,
        population: turn.population,
      }),
  };
});

vi.mock("eve/context", async (original) => ({
  ...(await original<typeof EveContext>()),
  defineState: <T>(_name: string, initial: () => T) => {
    let value = initial();
    return {
      get: () => value,
      update: (change: (current: T) => T) => {
        value = change(value);
      },
    };
  },
}));

/** The made-up site: its pages by path, with what each element is. */
const site = {
  path: "/",
  findLabel: "Find a table",
  values: new Map<string, string>(),
  /** The review page names a booking fee (cold audit 239). */
  fee: false,
  /** Each slot's link says it goes to the details form (cold audit 240). */
  slotsGoTo: false,
};
const acted: PageAction[] = [];

function elementsHere(): (ElementTarget & { ref: string })[] {
  const base = {
    origin: "http://book.example",
    enabled: true,
    pageText: textHere(),
  };
  switch (site.path) {
    case "/":
      return [
        {
          ...base,
          ref: "e1",
          role: "combobox",
          name: "Party size",
          field: "choice",
        },
        { ...base, ref: "e2", role: "button", name: site.findLabel },
      ];
    case "/slots":
      return ["7:00 pm", "7:30 pm", "8:00 pm"].map((name, at) =>
        Object.assign(
          {},
          base,
          {
            ref: `e${String(at + 3)}`,
            role: "link",
            name,
          },
          site.slotsGoTo ? { goesTo: "/details" } : {}
        )
      );
    case "/details":
      return [
        {
          ...base,
          ref: "e7",
          role: "textbox",
          name: "Your name",
          fieldKind: "name",
          field: "text",
        },
        {
          ...base,
          ref: "e8",
          role: "textbox",
          name: "Email",
          fieldKind: "email",
          field: "text",
        },
        { ...base, ref: "e9", role: "button", name: "Continue" },
      ];
    case "/review":
      return [{ ...base, ref: "e10", role: "button", name: "Confirm booking" }];
    default:
      return [{ ...base, ref: "e11", role: "link", name: "Home" }];
  }
}

function textHere() {
  switch (site.path) {
    case "/review":
      return `Review your booking\nParty ${site.values.get("e1") ?? ""}${site.fee ? "\nBooking fee $2.00" : ""}\nTotal $40.00`;
    case "/confirm":
      return "Booked. See you soon.";
    default:
      return `Corner Table ${site.path}`;
  }
}

function snapshotOf(): PageSnapshot {
  return {
    url: `http://book.example${site.path}`,
    title: "Corner Table",
    text: textHere(),
    // As every adapter that reads pages gives them: its lines, and that it read them whole.
    lines: textHere(),
    whole: true,
    elements: elementsHere().map(({ ref, role, name }) => ({
      ref,
      role,
      name,
    })),
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
    fingerprint: `${site.path}|${String(acted.length)}`,
  };
}

/** Where each press goes. */
const moves = new Map([
  ["e2", "/slots"],
  ["e3", "/details"],
  ["e4", "/details"],
  ["e5", "/details"],
  ["e9", "/review"],
  ["e10", "/confirm"],
]);

const port: Partial<BrowserPort> = {
  observe: () => Promise.resolve(snapshotOf()),
  target: (_id, pointer) =>
    Promise.resolve(
      "ref" in pointer
        ? (elementsHere().find((one) => one.ref === pointer.ref) ?? null)
        : null
    ),
  act: (_id, action): Promise<ActOutcome> => {
    acted.push(action);
    let navigated = false;
    if (action.type === "navigate") {
      site.path = new URL(action.url).pathname;
      navigated = true;
    } else if (action.type === "fill") {
      site.values.set(action.ref, action.text);
    } else if (action.type === "select") {
      site.values.set(action.ref, action.option);
    } else if (action.type === "click") {
      const to = moves.get(action.ref);
      if (to !== undefined) {
        site.path = to;
        navigated = true;
      }
    }
    return Promise.resolve({ url: snapshotOf().url, navigated });
  },
};

const decided = vi.hoisted(() => ({ calls: 0, recipesOn: true }));
/** Whether the job is look-only (FRS3): off unless a test says so. */
const look = vi.hoisted(() => ({ only: false }));
vi.mock("@agent/subagents/browser-agent/lib/look-only", () => ({
  lookOnlyJob: () => Promise.resolve(look.only),
}));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: port,
        llm: {
          // Asked while exploring, whether a press later in a list commits: it is sure not. Asked
          // whether the page a bound press left confirms it (VC1): this site's plainly does.
          decide: async (request: {
            readonly questions: readonly { readonly id: string }[];
          }) => {
            decided.calls += 1;
            const { confirmationQuestionId, pressQuestionId } =
              await import("@core/turn/questions");
            return request.questions[0]?.id === confirmationQuestionId
              ? {
                  answers: [
                    {
                      id: confirmationQuestionId,
                      value: "succeeded",
                      probability: 0.97,
                    },
                  ],
                }
              : { answers: [{ id: pressQuestionId, probability: 0 }] };
          },
        },
        authorize: (action: { tool?: string; features?: readonly string[] }) =>
          Promise.resolve({
            outcome:
              action.tool === "site_recipe" &&
              action.features?.includes("browserRecipes") === true &&
              decided.recipesOn
                ? "allow"
                : "deny",
          }),
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/owned-browser", () => ({
  requireOwnedBrowserSession: () =>
    Promise.resolve({ sessionId: "b1", createdAt: "2026-11-06T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  // A search opened in their market (RR8): left as it was in these tests.
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
  // Every site in these tests is a test site, where a bound press goes as before (RV1).
  commitRefusalOn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve("evidence-1"),
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));

/** The recipes table, in memory, as the service's callers see it. */
interface StoredRow {
  id: string;
  site: string;
  flow: string;
  status: "active" | "stale";
  successes: number;
  consecutiveFailures: number;
  lastUsedAt: null;
  recipe: object;
}
const stored = vi.hoisted(() => {
  const rows: StoredRow[] = [];
  return { rows };
});
/** The database handle a service takes, which these stand-ins never touch. */
type Handle = typeof db;

vi.mock("@db/services/recipes", async () => {
  const { recipeSchema, staleAfterFailures } =
    await import("@core/browser/recipes/recipe");
  const shown = (row: (typeof stored.rows)[number]) => ({
    ...row,
    recipe: recipeSchema.safeParse(row.recipe).data,
  });
  return {
    saveRecipe: (_db: Handle, input: { recipe: Recipe }) => {
      const was = stored.rows.find(
        (row) =>
          row.site === input.recipe.site && row.flow === input.recipe.flow
      );
      if (was) {
        Object.assign(was, {
          recipe: input.recipe,
          status: "active",
          consecutiveFailures: 0,
        });
        return Promise.resolve({ id: was.id, replaced: true });
      }
      const id = `00000000-0000-4000-8000-00000000000${String(stored.rows.length + 1)}`;
      stored.rows.push({
        id,
        site: input.recipe.site,
        flow: input.recipe.flow,
        status: "active",
        successes: 0,
        consecutiveFailures: 0,
        lastUsedAt: null,
        recipe: structuredClone(input.recipe),
      });
      return Promise.resolve({ id, replaced: false });
    },
    recipesForSite: (
      _db: Handle,
      _scope: AccessScope,
      _market: string,
      on: string
    ) =>
      Promise.resolve(stored.rows.filter((row) => row.site === on).map(shown)),
    noteReplay: (_db: Handle, input: { id: string; ok: boolean }) => {
      const row = stored.rows.find((one) => one.id === input.id);
      if (!row) return Promise.resolve(undefined);
      if (input.ok) {
        row.successes += 1;
        row.consecutiveFailures = 0;
      } else {
        row.consecutiveFailures += 1;
        if (row.consecutiveFailures >= staleAfterFailures) row.status = "stale";
      }
      return Promise.resolve({
        status: row.status,
        consecutiveFailures: row.consecutiveFailures,
      });
    },
  };
});

const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { default: shareDetails } =
  await import("@agent/subagents/browser-agent/tools/share_details");
const { default: siteRecipe } =
  await import("@agent/subagents/browser-agent/tools/site_recipe");
const { listGate } = await import("@agent/subagents/browser-agent/lib/commit");
const { endRun } = await import("@agent/subagents/browser-agent/lib/session");
const { clearTrail } =
  await import("@agent/subagents/browser-agent/lib/recipes/trail");

const context = toolContextFor({ parentSessionId: "root-1" });
const commitSchema = z.object({
  site: z.string(),
  button: z.string(),
  total: z.string(),
  check: z.string(),
  // What is booked, as the summary shows it (BA-SLOT-BIND): copied exactly with the rest.
  booked: z.array(z.string()).optional(),
});
type ActInput = Parameters<typeof browserAct.execute>[0];

const act = (input: Omit<ActInput, "session_id">, id = "b1") =>
  browserAct.execute({ session_id: id, ...input }, context);
const recipe = (
  input: Omit<Parameters<typeof siteRecipe.execute>[0], "session_id">,
  id = "b1"
) => siteRecipe.execute({ session_id: id, ...input }, context);
/** What site_recipe said, as one string, to look for words in. */
const said = (result: Awaited<ReturnType<typeof recipe>>) =>
  JSON.stringify(result);
const gateOf = (input: ActInput) =>
  listGate({
    ...context,
    abortSignal: new AbortController().signal,
    toolName: "browser_act",
    toolInput: input,
  });

/** A run that explores the site with browser_act and books once, after the bound yes. */
async function exploreAndBook(id = "b1") {
  site.path = "/";
  await act({ action: "select", ref: "e1", option: "2" }, id);
  await act(
    { action: "click", ref: "e2", expect: { url_includes: "/slots" } },
    id
  );
  await act(
    { action: "click", ref: "e4", expect: { url_includes: "/details" } },
    id
  );
  await shareDetails.execute(
    { session_id: id, site: "book.example", details: ["name", "email"] },
    context
  );
  const listed = await act(
    {
      actions: [
        { action: "fill", ref: "e7", text: "Asha Rao" },
        { action: "fill", ref: "e8", text: "asha@example.com" },
        { action: "click", ref: "e9", expect: { url_includes: "/review" } },
      ],
    },
    id
  );
  expect(listed).toMatchObject({
    results: [{}, {}, { verification: "confirmed" }],
  });
  // The gate sends the press back with what to ask, and the run takes the booking budget.
  const asked = await gateOf({ session_id: id, action: "click", ref: "e10" });
  const { reason } = z.object({ reason: z.string() }).parse(asked);
  const commit = commitSchema.parse(
    JSON.parse(/commit: (\{.*?\}), copied/u.exec(reason)?.[1] ?? "{}")
  );
  expect(
    await gateOf({ session_id: id, action: "click", ref: "e10", commit })
  ).toBe("user-approval");
  return act({ action: "click", ref: "e10", commit }, id);
}

beforeEach(() => {
  acted.length = 0;
  site.path = "/";
  site.findLabel = "Find a table";
  site.fee = false;
  site.slotsGoTo = false;
  look.only = false;
  site.values.clear();
  stored.rows.length = 0;
  decided.calls = 0;
  decided.recipesOn = true;
  for (const id of ["b1", "b2", "b3", "b4"]) {
    endRun(id);
    clearTrail(id);
  }
});

describe("a replay's stop before the press that commits them", () => {
  it("hands back the commit fields browser_act's gate asks with, fees and all (cold audit 239)", async () => {
    await exploreAndBook();
    await recipe({ action: "save", flow: "book_table" });
    site.path = "/";
    site.fee = true;
    await shareDetails.execute(
      { session_id: "b2", site: "book.example", details: ["name", "email"] },
      context
    );
    const replayed = await recipe(
      {
        action: "run",
        flow: "book_table",
        values: {
          party_size: "4",
          choice: "8:00 pm",
          your_name: "Ravi Menon",
          email: "ravi@example.com",
        },
      },
      "b2"
    );
    const { commit } = z
      .object({ commit: z.record(z.string(), z.unknown()) })
      .parse(replayed);
    expect(commit).toHaveProperty("fees");
    expect(
      await gateOf({
        session_id: "b2",
        action: "click",
        ref: "e10",
        // SAFETY: the fields the replay handed back, which this test sends on exactly as a model would.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The replay's own commit fields, untouched.
        commit: commit as never,
      })
    ).toBe("user-approval");
  });
});

describe("a replay for a look-only job", () => {
  it("stops before a press into a booking, as browser_act would refuse it (cold audit 240)", async () => {
    site.slotsGoTo = true;
    await exploreAndBook();
    await recipe({ action: "save", flow: "book_table" });
    site.path = "/";
    acted.length = 0;
    look.only = true;
    await recipe(
      {
        action: "run",
        flow: "book_table",
        values: { party_size: "4", choice: "8:00 pm" },
      },
      "b3"
    );
    // The time's link opens the details form, a booking step: the replay stops before it.
    expect(acted).toContainEqual({ type: "click", ref: "e2" });
    expect(acted).not.toContainEqual({ type: "click", ref: "e5" });
  });
});

describe("a saved route through a site", () => {
  it("is saved from a confirmed booking with nothing of them, and replayed with other values to the press that commits them", async () => {
    const booked = await exploreAndBook();
    expect(booked).toMatchObject({ receipt_id: "evidence-1" });
    expect(await recipe({ action: "save", flow: "book_table" })).toMatchObject({
      saved: "book_table",
      site: "book.example",
      steps: 7,
      slots: ["party_size", "choice", "your_name", "email"],
    });
    const kept = JSON.stringify(stored.rows[0]?.recipe);
    for (const theirs of ["Asha", "asha@", "7:30"]) {
      expect(kept).not.toContain(theirs);
    }

    // A later job: another browser, other values.
    site.path = "/";
    acted.length = 0;
    expect(await recipe({ action: "list" }, "b2")).toMatchObject({
      site: "book.example",
      flows: [{ flow: "book_table", usable: true, steps: 7 }],
    });
    const values = {
      party_size: "4",
      choice: "8:00 pm",
      your_name: "Ravi Menon",
      email: "ravi@example.com",
    };
    // Their details go in only after their yes for this site, asked before any step runs.
    const unshared = await recipe(
      { action: "run", flow: "book_table", values },
      "b2"
    );
    expect(unshared).toMatchObject({ done: false });
    expect(said(unshared)).toContain("share_details");
    expect(acted).toEqual([]);
    await shareDetails.execute(
      { session_id: "b2", site: "book.example", details: ["name", "email"] },
      context
    );
    const before = decided.calls;
    const replayed = await recipe(
      { action: "run", flow: "book_table", values },
      "b2"
    );
    expect(decided.calls - before).toBe(0);
    expect(replayed).toMatchObject({
      commit: {
        site: "book.example",
        button: "Confirm booking",
        total: "$40.00",
      },
    });
    expect(said(replayed)).toContain("ref e10");
    expect(acted).toEqual([
      { type: "select", ref: "e1", option: "4" },
      { type: "click", ref: "e2" },
      { type: "click", ref: "e5" },
      { type: "fill", ref: "e7", text: "Ravi Menon" },
      { type: "fill", ref: "e8", text: "ravi@example.com" },
      { type: "click", ref: "e9" },
    ]);
    expect(site.path).toBe("/review");

    // The press itself goes only through browser_act's gate, which asks them, fresh.
    const { commit } = z.object({ commit: commitSchema }).parse(replayed);
    expect(
      await gateOf({ session_id: "b2", action: "click", ref: "e10", commit })
    ).toBe("user-approval");
    // Without the fields it is never pressed.
    await expect(act({ action: "click", ref: "e10" }, "b2")).rejects.toThrow(
      "was not asked about"
    );
    expect(acted.some((one) => "ref" in one && one.ref === "e10")).toBe(false);
    expect(stored.rows[0]?.successes).toBe(1);
  });

  it("is not saved from a booking whose final press never went", async () => {
    site.path = "/";
    await act({ action: "select", ref: "e1", option: "2" });
    await act({
      action: "click",
      ref: "e2",
      expect: { url_includes: "/slots" },
    });
    await act({
      action: "click",
      ref: "e4",
      expect: { url_includes: "/details" },
    });
    await act({
      action: "click",
      ref: "e9",
      expect: { url_includes: "/review" },
    });
    // The press is sent back to be asked about, and they never say yes.
    expect(
      await gateOf({ session_id: "b1", action: "click", ref: "e10" })
    ).toMatchObject({
      type: "denied",
    });
    expect(await recipe({ action: "save", flow: "book_table" })).toMatchObject({
      saved: false,
    });
    expect(stored.rows).toEqual([]);
  });

  it("goes stale after two failed replays, and the next run is told to explore", async () => {
    await exploreAndBook();
    await recipe({ action: "save", flow: "book_table" });
    site.findLabel = "Search tables";
    const values = { party_size: "4", choice: "8:00 pm" };
    for (const id of ["b2", "b3"]) {
      site.path = "/";
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two replays, one after the other.
      const failed = await recipe(
        { action: "run", flow: "book_table", values },
        id
      );
      expect(said(failed)).toContain("Step 2 was not as saved");
      expect(said(failed)).toContain("Carry on from this page yourself");
    }
    expect(stored.rows[0]?.status).toBe("stale");
    site.path = "/";
    acted.length = 0;
    const refused = await recipe(
      { action: "run", flow: "book_table", values },
      "b4"
    );
    expect(refused).toMatchObject({ done: false });
    expect(said(refused)).toContain("stopped matching");
    expect(acted).toEqual([]);
    expect(await recipe({ action: "list" }, "b4")).toMatchObject({
      flows: [{ flow: "book_table", usable: false }],
    });
  });

  it("does nothing where the market has recipes off", async () => {
    decided.recipesOn = false;
    expect(await recipe({ action: "list" })).toMatchObject({ done: false });
    expect(acted).toEqual([]);
  });
});
