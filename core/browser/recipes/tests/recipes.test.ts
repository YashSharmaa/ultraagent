/**
 * Recipes as data (decisions REC1 to REC4): made only from a confirmed run, with nothing of the
 * person in them, read back only in the format this code writes, and replayed step by step on a
 * fake page with every step checked, stopping before any press that commits them.
 */
import { describe, expect, it } from "vitest";
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageSnapshot,
} from "../../../ports/browser";
import type { Ctl } from "../../../ports/common";
import { recipeSchema, recipeVersion } from "../recipe";
import type { Recipe } from "../recipe";
import { compileRecipe } from "../record";
import type { TrailStep } from "../record";
import { replayRecipe } from "../replay";
import type { ReplayGuard, ReplayPort } from "../replay";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const step = (
  over: Partial<TrailStep> & Pick<TrailStep, "action">
): TrailStep => ({
  commit: false,
  receipt: false,
  verification: "confirmed",
  navigated: false,
  afterPath: "/",
  ...over,
});

/** A table booking as a confirmed run did it, ending at its one bound press. */
const booked: TrailStep[] = [
  step({
    action: "select",
    role: "combobox",
    name: "Party size",
    afterPath: "/",
  }),
  step({
    action: "click",
    role: "button",
    name: "Find a table",
    navigated: true,
    afterPath: "/slots",
  }),
  step({
    action: "click",
    role: "button",
    name: "More dates",
    verification: "refuted",
    afterPath: "/slots",
  }),
  step({
    action: "click",
    role: "link",
    name: "7:30 pm",
    navigated: true,
    afterPath: "/details",
  }),
  step({
    action: "fill",
    role: "textbox",
    name: "Your name",
    personal: "name",
    verification: "inconclusive",
    afterPath: "/details",
  }),
  step({
    action: "fill",
    role: "textbox",
    name: "Email",
    personal: "email",
    verification: "inconclusive",
    afterPath: "/details",
  }),
  step({
    action: "click",
    role: "button",
    name: "Continue",
    navigated: true,
    afterPath: "/review",
  }),
  step({
    action: "click",
    role: "button",
    name: "Confirm booking",
    commit: true,
    receipt: true,
    navigated: true,
    afterPath: "/confirm",
  }),
  step({ action: "click", role: "link", name: "Home", afterPath: "/" }),
];

const typed = ["Asha Rao", "asha@example.com", "2"];
const leaks = (text: string) =>
  typed.some(
    (value) =>
      value.length >= 3 && text.toLowerCase().includes(value.toLowerCase())
  );

const compile = (trail: readonly TrailStep[], booking = true) =>
  compileRecipe(trail, {
    site: "book.example",
    flow: "book_table",
    start: "http://book.example/?ref=asha",
    booking,
    leaks,
  });

function recipeOf(trail: readonly TrailStep[] = booked): Recipe {
  const made = compile(trail);
  if (!("recipe" in made)) throw new Error(`refused: ${made.refused}`);
  return made.recipe;
}

describe("making a recipe", () => {
  it("keeps the route a confirmed booking took, with every value a slot and nothing of them", () => {
    const recipe = recipeOf();
    expect(recipe.version).toBe(recipeVersion);
    expect(recipe.start).toBe("http://book.example/");
    // The press that did nothing is left out, and the recipe ends at its one commit.
    expect(recipe.steps.map((one) => one.kind)).toEqual([
      "select",
      "click",
      "click",
      "fill",
      "fill",
      "click",
      "click",
    ]);
    expect(recipe.steps.at(-1)).toMatchObject({ kind: "click", commit: true });
    expect(recipe.slots.map(({ name }) => name)).toEqual([
      "party_size",
      "choice",
      "your_name",
      "email",
    ]);
    expect(recipe.slots.find(({ name }) => name === "choice")?.hint).toContain(
      "d:dd pm"
    );
    const stored = JSON.stringify(recipe);
    for (const value of ["Asha", "asha@", "7:30", "ref="]) {
      expect(stored).not.toContain(value);
    }
  });

  it("is not made from a booking that was never seen through, or a run that ended unconfirmed", () => {
    expect(compile(booked.slice(0, 7))).toEqual({ refused: "no_receipt" });
    expect(
      compile(
        booked.map((one) => (one.commit ? { ...one, receipt: false } : one))
      )
    ).toEqual({ refused: "no_receipt" });
    const looked = [
      step({ action: "select", role: "combobox", name: "Party size" }),
      step({
        action: "click",
        role: "button",
        name: "Find a table",
        verification: "inconclusive",
      }),
    ];
    expect(compile(looked, false)).toEqual({ refused: "not_confirmed" });
    expect(
      compile(
        [booked[0]].filter((one) => one !== undefined),
        false
      )
    ).toEqual({ refused: "too_short" });
  });

  it("refuses a run that held a secret field, or a label, path or address holding them", () => {
    expect(
      compile([
        ...booked.slice(0, 2),
        step({ action: "fill", secret: true }),
        ...booked.slice(2),
      ])
    ).toEqual({ refused: "secret_field" });
    // A press labelled with what they typed is a slot whose hint says nothing of it.
    const named = recipeOf([
      ...booked.slice(0, 2),
      step({ action: "click", role: "button", name: "Continue as Asha Rao" }),
      ...booked.slice(2),
    ]);
    expect(named.steps[2]).toMatchObject({
      kind: "click",
      at: { slot: "choice" },
    });
    expect(JSON.stringify(named)).not.toContain("Asha");
    // A press that commits them and is labelled with them is no recipe at all.
    expect(
      compile(
        booked.map((one) =>
          one.commit ? { ...one, name: "Book for asha@example.com" } : one
        )
      )
    ).toEqual({ refused: "personal_value" });
    expect(
      compile([
        ...booked.slice(0, 2),
        step({ action: "fill", role: "textbox", name: "Asha Rao's note" }),
        ...booked.slice(2),
      ])
    ).toEqual({ refused: "personal_value" });
    expect(
      compile([
        ...booked.slice(0, 2),
        step({
          action: "click",
          role: "link",
          name: "Open",
          afterPath: "/u/asha@example.com",
        }),
        ...booked.slice(2),
      ])
    ).toEqual({ refused: "personal_value" });
  });

  it("reads back only the format it writes", () => {
    const recipe = recipeOf();
    expect(recipeSchema.safeParse(structuredClone(recipe)).data).toEqual(
      recipe
    );
    expect(
      recipeSchema.safeParse({ ...recipe, version: 2 }).data
    ).toBeUndefined();
    expect(
      recipeSchema.safeParse({
        ...recipe,
        steps: [{ kind: "script", code: "x" }],
      }).data
    ).toBeUndefined();
  });
});

/** A made-up three-page site: a party size and a time, details, then a review with a total. */
interface Fake {
  readonly acted: PageAction[];
  readonly port: ReplayPort;
  path: string;
  /** Change a page's label, as a site redesign would. */
  findLabel: string;
  /** The email field shows only once a name is in, as a form that grows as it is filled. */
  growing: boolean;
  observed: number;
}

function fakeSite(): Fake {
  const state: Omit<Fake, "port"> = {
    acted: [],
    path: "/",
    findLabel: "Find a table",
    growing: false,
    observed: 0,
  };
  const fake = state;
  const elementsOf = () => {
    switch (fake.path) {
      case "/":
        return [
          { ref: "e1", role: "combobox", name: "Party size" },
          { ref: "e2", role: "button", name: fake.findLabel },
        ];
      case "/slots":
        return ["7:00 pm", "7:30 pm", "8:00 pm"].map((name, at) => ({
          ref: `e${String(at + 3)}`,
          role: "link",
          name,
        }));
      case "/details":
        return [
          { ref: "e7", role: "textbox", name: "Your name" },
          ...(fake.growing &&
          !fake.acted.some((one) => one.type === "fill" && one.ref === "e7")
            ? []
            : [{ ref: "e8", role: "textbox", name: "Email" }]),
          { ref: "e9", role: "button", name: "Continue" },
        ];
      default:
        return [{ ref: "e10", role: "button", name: "Confirm booking" }];
    }
  };
  const snapshot = (): PageSnapshot => ({
    url: `http://book.example${fake.path}`,
    title: "Book",
    text: fake.path === "/review" ? "Total $40.00" : `page ${fake.path}`,
    elements: elementsOf(),
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
    fingerprint: `${fake.path}|${String(fake.acted.length)}`,
  });
  const targetOf = (ref: string): ElementTarget | null => {
    const found = elementsOf().find((element) => element.ref === ref);
    if (!found) return null;
    return {
      ref,
      role: found.role,
      name: found.name,
      origin: "http://book.example",
      enabled: true,
      pageText: snapshot().text,
      fieldKind:
        found.name === "Email"
          ? "email"
          : found.name === "Your name"
            ? "name"
            : undefined,
    };
  };
  const moves = new Map([
    ["e2", "/slots"],
    ["e3", "/details"],
    ["e4", "/details"],
    ["e5", "/details"],
    ["e9", "/review"],
    ["e10", "/confirm"],
  ]);
  const port: ReplayPort = {
    observe: () => {
      fake.observed += 1;
      return Promise.resolve(snapshot());
    },
    target: (_id, pointer) =>
      Promise.resolve("ref" in pointer ? targetOf(pointer.ref) : null),
    act: (_id, action): Promise<ActOutcome> => {
      fake.acted.push(action);
      let navigated = false;
      if (action.type === "navigate") {
        fake.path = new URL(action.url).pathname;
        navigated = true;
      } else if (action.type === "click") {
        const to = moves.get(action.ref);
        if (to !== undefined) {
          fake.path = to;
          navigated = true;
        }
      }
      return Promise.resolve({ url: snapshot().url, navigated });
    },
  };
  return Object.assign(state, { port });
}

const sharing: ReplayGuard = {
  commits: (_action, target) => /confirm/iu.test(target.name),
  mayShare: () => true,
  mayGo: (address) =>
    Promise.resolve(address.startsWith("http://book.example/")),
};

const values = {
  party_size: "4",
  choice: "8:00 pm",
  your_name: "Ravi Menon",
  email: "ravi@example.com",
};

describe("replaying a recipe", () => {
  it("runs every step with the new values and stops before the press that commits them", async () => {
    const fake = fakeSite();
    const ran: string[] = [];
    const result = await replayRecipe({
      port: fake.port,
      sessionId: "b1",
      ctl,
      recipe: recipeOf(),
      values,
      guard: { ...sharing, ran: (one) => ran.push(one.action) },
    });
    expect(result).toMatchObject({ outcome: "at_commit", step: 6, ref: "e10" });
    expect(fake.acted).toEqual([
      { type: "select", ref: "e1", option: "4" },
      { type: "click", ref: "e2" },
      { type: "click", ref: "e5" },
      { type: "fill", ref: "e7", text: "Ravi Menon" },
      { type: "fill", ref: "e8", text: "ravi@example.com" },
      { type: "click", ref: "e9" },
    ]);
    expect(
      fake.acted.some((action) => "ref" in action && action.ref === "e10")
    ).toBe(false);
    expect(ran).toHaveLength(6);
  });

  it("reads a field's page again only when it must, and finds what a field brought up", async () => {
    const fake = fakeSite();
    fake.growing = true;
    const result = await replayRecipe({
      port: fake.port,
      sessionId: "b1",
      ctl,
      recipe: recipeOf(),
      values,
      guard: sharing,
    });
    expect(result).toMatchObject({ outcome: "at_commit", step: 6 });
    expect(fake.acted.filter((one) => one.type === "fill")).toHaveLength(2);
    // The first reading, one after each press, one when the email field was not in the
    // reading from before the name went in, and none after the select or the email.
    expect(fake.observed).toBe(5);
  });

  it("stops before a press its code reads as committing, even one recorded as not", async () => {
    const fake = fakeSite();
    const recipe = recipeOf();
    const result = await replayRecipe({
      port: fake.port,
      sessionId: "b1",
      ctl,
      recipe,
      values,
      guard: {
        ...sharing,
        commits: (_action, target) => target.name === "Continue",
      },
    });
    expect(result).toMatchObject({ outcome: "at_commit", step: 5, ref: "e9" });
  });

  it("puts their details in only where they said yes for the site", async () => {
    const fake = fakeSite();
    const result = await replayRecipe({
      port: fake.port,
      sessionId: "b1",
      ctl,
      recipe: recipeOf(),
      values,
      guard: { ...sharing, mayShare: () => false },
    });
    expect(result).toMatchObject({
      outcome: "refused",
      why: "share_first",
      kind: "name",
    });
    expect(fake.acted.some((action) => action.type === "fill")).toBe(false);
  });

  it("needs every slot, and fails at the first step the page no longer has", async () => {
    const missing = await replayRecipe({
      port: fakeSite().port,
      sessionId: "b1",
      ctl,
      recipe: recipeOf(),
      values: { ...values, choice: "" },
      guard: sharing,
    });
    expect(missing).toMatchObject({
      outcome: "refused",
      why: "slot_missing",
      slot: "choice",
    });

    const redesigned = fakeSite();
    redesigned.findLabel = "Search";
    const result = await replayRecipe({
      port: redesigned.port,
      sessionId: "b1",
      ctl,
      recipe: recipeOf(),
      values,
      guard: sharing,
    });
    expect(result).toMatchObject({
      outcome: "failed",
      step: 1,
      cause: "missing",
    });
    // It looked for the words, and pressed nothing it could not find.
    expect(
      redesigned.acted.filter((action) => action.type === "click")
    ).toEqual([]);
  });

  it("goes nowhere the guard does not allow", async () => {
    const fake = fakeSite();
    fake.path = "/elsewhere";
    const result = await replayRecipe({
      port: fake.port,
      sessionId: "b1",
      ctl,
      recipe: recipeOf(),
      values,
      guard: { ...sharing, mayGo: () => Promise.resolve(false) },
    });
    expect(result).toMatchObject({ outcome: "refused", why: "off_site" });
    expect(fake.acted).toEqual([]);
  });
});
