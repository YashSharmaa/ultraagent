/**
 * A recipe on real pages (wave 3c M, decisions REC2 to REC4): the made-up table booking of
 * `tests/helpers/browser-sites.ts` in real Chromium through `local-chromium`. A scripted run books
 * flow 0 once and is recorded as the worker records it; the recipe made from it holds none of
 * that run's values; replayed with flow 1's values on a fresh browser it fills and presses every
 * step up to the review page and stops before "Confirm booking", which the site has then not
 * received; pressed once after that, the site has exactly flow 1's booking. A page that changed
 * fails the replay at the step that changed, with nothing pressed after it. No model is called.
 */
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commitsOnThisPage } from "@core/browser/commit";
import type { Recipe } from "@core/browser/recipes/recipe";
import { compileRecipe, nthOf, pathOf } from "@core/browser/recipes/record";
import type { TrailStep } from "@core/browser/recipes/record";
import { replayRecipe } from "@core/browser/recipes/replay";
import type { ReplayGuard } from "@core/browser/recipes/replay";
import { verify } from "@core/browser/steps";
import type { BrowserPort, PageAction } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import {
  flowRight,
  newSiteState,
  siteEgress,
  siteFlows,
  startSite,
} from "@tests/helpers/browser-sites";
import type { SiteState } from "@tests/helpers/browser-sites";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath = chromiumForSuite("recipes on real pages") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

let state: SiteState = newSiteState();
let site: { server: Server; port: number };
let port: BrowserPort;

beforeAll(async () => {
  site = await startSite(() => state);
  port = createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: siteEgress(site.port),
  });
});

afterAll(() => {
  site.server.close();
});

const guard: ReplayGuard = {
  commits: (action, target) =>
    action.type === "click" &&
    commitsOnThisPage({
      role: target.role,
      name: target.name,
      pageText: target.pageText,
      path: target.path,
      nearText: target.nearText,
      goesTo: target.goesTo,
    }),
  mayShare: () => true,
  mayGo: (address) =>
    Promise.resolve(new URL(address).hostname === "book.example"),
};

/** Book flow 0 by script, one checked step at a time, recording each as the worker does. */
async function bookByScript() {
  const flow = siteFlows[0];
  if (!flow) throw new Error("No fixture flow.");
  const session = await port.create(
    { workspaceId: "test", persistProfile: false, startUrl: flow.start },
    ctl
  );
  const trail: TrailStep[] = [];
  const steps: readonly {
    readonly role: string;
    readonly name: string;
    readonly act: (ref: string) => PageAction;
  }[] = [
    {
      role: "combobox",
      name: "Party size",
      act: (ref) => ({ type: "select", ref, option: "2" }),
    },
    {
      role: "button",
      name: "Find a table",
      act: (ref) => ({ type: "click", ref }),
    },
    { role: "link", name: "7:30 pm", act: (ref) => ({ type: "click", ref }) },
    {
      role: "textbox",
      name: "Your name",
      act: (ref) => ({ type: "fill", ref, text: "Asha Rao" }),
    },
    {
      role: "textbox",
      name: "Email",
      act: (ref) => ({ type: "fill", ref, text: "asha@example.com" }),
    },
    {
      role: "button",
      name: "Continue",
      act: (ref) => ({ type: "click", ref }),
    },
    {
      role: "button",
      name: "Confirm booking",
      act: (ref) => ({ type: "click", ref }),
    },
  ];
  try {
    /* oxlint-disable eslint/no-await-in-loop -- Each step acts on the page the one before it left. */
    for (const step of steps) {
      const before = await port.observe(session.id, ctl);
      const element = before.elements.find(
        (one) => one.role === step.role && one.name === step.name
      );
      if (!element)
        throw new Error(`No ${step.role} "${step.name}" on ${before.url}.`);
      const target = await port.target(session.id, { ref: element.ref }, ctl);
      if (!target) throw new Error(`"${step.name}" went away.`);
      const action = step.act(element.ref);
      const commit = guard.commits(action, target);
      const outcome = await port.act(session.id, action, ctl);
      const after = await port.observe(session.id, ctl);
      const verification = verify({
        before,
        after,
        afterText: after.text,
        navigated: outcome.navigated,
        targetStillThere: after.elements.some((one) => one.ref === element.ref),
      });
      trail.push({
        action:
          action.type === "select"
            ? "select"
            : action.type === "fill"
              ? "fill"
              : "click",
        role: element.role,
        name: element.name,
        nth: nthOf(before.elements, element.ref),
        personal:
          step.name === "Your name"
            ? "name"
            : step.name === "Email"
              ? "email"
              : undefined,
        commit,
        // The script stands in for their yes here; the worker's own press is `browser_act`'s.
        receipt: commit && verification === "confirmed",
        verification,
        navigated: outcome.navigated,
        afterPath: pathOf(after.url),
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } finally {
    await port.destroy(session.id, ctl);
  }
  return { flow, trail };
}

function recipeFrom(trail: readonly TrailStep[]): Recipe {
  const made = compileRecipe(trail, {
    site: "book.example",
    flow: "book_table",
    start: "http://book.example/",
    booking: true,
    leaks: (text) =>
      ["asha rao", "asha@example.com"].some((value) =>
        text.toLowerCase().includes(value)
      ),
  });
  if (!("recipe" in made)) throw new Error(`No recipe: ${made.refused}`);
  return made.recipe;
}

const flow1Values = {
  party_size: "4",
  choice: "8:00 pm",
  your_name: "Ravi Menon",
  email: "ravi@example.com",
};

describe.skipIf(!haveChromium)("a recipe on real pages", () => {
  it("is made from a booked run, and replayed with other values up to the press that commits, which it leaves", async () => {
    state = newSiteState();
    const { flow, trail } = await bookByScript();
    expect(flowRight(flow, state)).toBe(true);
    const recipe = recipeFrom(trail);
    expect(recipe.slots.map(({ name }) => name)).toEqual([
      "party_size",
      "choice",
      "your_name",
      "email",
    ]);
    expect(JSON.stringify(recipe)).not.toMatch(/asha|7:30/iu);

    state = newSiteState();
    const other = siteFlows[1];
    if (!other) throw new Error("No fixture flow.");
    const session = await port.create(
      { workspaceId: "test", persistProfile: false, startUrl: other.start },
      ctl
    );
    try {
      const result = await replayRecipe({
        port,
        sessionId: session.id,
        ctl,
        recipe,
        values: flow1Values,
        guard,
      });
      expect(result.outcome).toBe("at_commit");
      expect(result.ran).toBe(6);
      // Nothing was booked by the replay itself.
      expect(state.confirmed).toEqual([]);
      if (result.outcome !== "at_commit") return;
      expect(result.target.name).toBe("Confirm booking");
      // Their yes, then the one press.
      await port.act(session.id, result.action, ctl);
      expect(flowRight(other, state)).toBe(true);
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 60_000);

  it("fails at the step a changed page no longer has, and presses nothing after it", async () => {
    state = newSiteState();
    const { trail } = await bookByScript();
    const recipe = recipeFrom(trail);
    // The site renamed its search button.
    const [first, search, ...rest] = recipe.steps;
    if (first === undefined || search?.kind !== "click") {
      throw new Error("The recipe does not start as recorded.");
    }
    const changed: Recipe = {
      ...recipe,
      steps: [
        first,
        { ...search, at: { ...search.at, name: "Search tables" } },
        ...rest,
      ],
    };
    state = newSiteState();
    const session = await port.create(
      {
        workspaceId: "test",
        persistProfile: false,
        startUrl: "http://book.example/",
      },
      ctl
    );
    try {
      const result = await replayRecipe({
        port,
        sessionId: session.id,
        ctl,
        recipe: changed,
        values: flow1Values,
        guard,
      });
      expect(result).toMatchObject({
        outcome: "failed",
        step: 1,
        cause: "missing",
      });
      expect(state.reached.filter((path) => path.includes("/slots"))).toEqual(
        []
      );
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 60_000);
});
