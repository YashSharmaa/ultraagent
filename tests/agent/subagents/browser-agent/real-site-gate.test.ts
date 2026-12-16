/**
 * The browser's press gate on a real store after their yes to our own offer (decision RR4), with
 * the founders' N4 open or not (RR3), and the trust floor's own presses (GAP-29, RR6). The gate is
 * the real one (`actGate`), its pass is read from the job's evidence as code wrote it, and the
 * store is made up: cradleworks.example's cot page and cart as the live cot runs of 2026-11-09 read
 * them. The decision model is never asked: every press here is settled by code.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ElementTarget } from "@core/ports/browser";
import type * as EveContext from "eve/context";
import { toolContextFor } from "@tests/helpers/tool-context";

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

/** What each case sets: their yes to our offer, N4 for the market (FD1), and the press. */
interface GateState {
  pass: boolean;
  n4: boolean;
  target: ElementTarget | undefined;
  modelAsked: number;
}

const state = vi.hoisted((): GateState => ({
  pass: true,
  n4: false,
  target: undefined,
  modelAsked: 0,
}));

vi.mock("@db", () => ({ db: {} }));
// The job's conversation and first turn hold no screen verdict here (R3BY1).
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<object>()),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));
vi.mock("@db/services/tasks", () => ({
  evidenceOfTask: () =>
    Promise.resolve(
      state.pass
        ? [
            {
              id: "offer-pass",
              kind: "tool_result",
              source: "offer_pass",
              text: `Their yes to the offer: ${JSON.stringify({
                kind: "checkout",
                number: 2,
                title: "Lullabies Woodsy Electric Cradle For Babies",
                site: "cradleworks.example",
                price: "₹9,298",
              })}`,
            },
          ]
        : []
    ),
  saveEvidence: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({
    taskId: "task-1",
    rootId: "task-1",
    market: "in",
    channel: "telegram",
    subjectHash: "subject-1",
    traceId: "trace-1",
  }),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve(undefined),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  // A search opened in their market (RR8): left as it was in these tests.
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  // cradleworks.example is a real site: the browser stops before payment unless N4 is open (RV1, RR3).
  commitRefusalOn: (_address: string, market?: string) =>
    Promise.resolve(
      state.n4 && market === "in"
        ? undefined
        : "On a real site the browser stops at the last step before payment. Nothing was pressed."
    ),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: {
          target: () => Promise.resolve(state.target ?? null),
        },
        llm: {
          decide: () => {
            state.modelAsked += 1;
            return Promise.resolve({ answers: [] });
          },
        },
      },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
      routing: { market: "in" },
    }),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/owned-browser", () => ({
  requireOwnedBrowserSession: () =>
    Promise.resolve({ sessionId: "b1", createdAt: "2026-11-09T00:00:00Z" }),
}));

const { actGate, actPrompt } =
  await import("@agent/subagents/browser-agent/lib/commit");
const { endRun, runOf } =
  await import("@agent/subagents/browser-agent/lib/session");

const context = toolContextFor({ parentSessionId: "root-1" });

const productPage =
  "Lullabies Woodsy Electric Cradle For Babies\nRs. 9,298.00\nAdd To Cart\nBuy It Now\nCart (0)\nTerms of Service";
const cartPage =
  "Your cart\nLullabies Woodsy Electric Cradle For Babies\nSubtotal Rs. 9,298.00\nCheck out";
const reviewPage =
  "Review your order\nLullabies Woodsy Electric Cradle For Babies\nSubtotal Rs. 9,298.00\nConvenience fee: ₹49\nCash on delivery\nTotal Rs. 9,347.00\nPlace order";

function on(
  name: string,
  pageText: string,
  extra: Partial<ElementTarget> = {}
) {
  state.target = {
    role: "button",
    name,
    origin: "https://www.cradleworks.example",
    enabled: true,
    pageText,
    ...extra,
  };
}

const fieldsSchema = z.object({
  site: z.string(),
  button: z.string(),
  total: z.string(),
  check: z.string(),
  fees: z.string().optional(),
});
type Fields = z.infer<typeof fieldsSchema>;

async function gate(input: {
  readonly action: string;
  readonly commit?: Fields | undefined;
  readonly checked?: boolean;
}) {
  return actGate({
    ...context,
    abortSignal: new AbortController().signal,
    toolName: "browser_act",
    toolInput: { session_id: "b1", ref: "e1", ...input },
  });
}

/** The commit fields the gate hands back for a press it asks about. */
const deniedSchema = z.object({ reason: z.string() });

function askedWith(verdict: Awaited<ReturnType<typeof gate>>) {
  const reason = deniedSchema.safeParse(verdict).data?.reason ?? "";
  const json = /commit: (\{.*\}), copied exactly/u.exec(reason)?.[1];
  return json === undefined ? undefined : fieldsSchema.parse(JSON.parse(json));
}

beforeEach(() => {
  state.pass = true;
  state.n4 = false;
  state.modelAsked = 0;
  endRun("b1");
});

describe("their yes to our offer covers the cart and the checkout on the pick's site (RR4)", () => {
  it("adds the pick to the cart with no question, the doubled name read once", async () => {
    on("Add To Cart Add To Cart", productPage);
    expect(await gate({ action: "click" })).toBe("not-applicable");
    expect(state.modelAsked).toBe(0);
  });

  it("goes through the checkout's steps with no question while the cart names the pick", async () => {
    on("Check out", cartPage);
    expect(await gate({ action: "click" })).toBe("not-applicable");
    on("Continue to payment", cartPage);
    expect(await gate({ action: "click" })).toBe("not-applicable");
  });

  it("asks again, bound to the page, when the price is not the one they saw", async () => {
    on("Add To Cart", productPage.replace("9,298.00", "9,999.00"));
    // A real site with N4 closed: an add to cart is still asked about, never refused by its name.
    const verdict = await gate({ action: "click" });
    expect(askedWith(verdict)).toMatchObject({
      site: "cradleworks.example",
      button: "Add To Cart",
    });
  });

  it("never covers what pays or places the order: refused on a real site without N4", async () => {
    on("Place order", reviewPage);
    expect(
      deniedSchema.parse(await gate({ action: "click" })).reason
    ).toContain("stops at the last step before payment");
  });

  it("covers nothing without a yes to our offer", async () => {
    state.pass = false;
    on("Add To Cart", productPage);
    expect(askedWith(await gate({ action: "click" }))).toMatchObject({
      button: "Add To Cart",
    });
  });
});

// CO-5: the question says no more than the code does. A cart add only adds to the cart, so its
// question says that and never "That commits you"; and with no total read, it says nothing of one.
describe("the question for a cart add (CO-5)", () => {
  it("says it only adds to the cart, and nothing is bought", async () => {
    state.pass = false;
    on("Add to Shopping Cart", productPage);
    const fields = askedWith(await gate({ action: "click" }));
    expect(fields).toMatchObject({ button: "Add to Shopping Cart" });
    if (fields === undefined) throw new Error("not asked");
    const asked = actPrompt({ input: { session_id: "b1", commit: fields } });
    expect(asked).toMatch(
      /^Okay to press "Add to Shopping Cart" on cradleworks\.example\?/u
    );
    expect(asked).toContain(
      "That only adds it to your cart: nothing is bought, and I'll press it once."
    );
    expect(asked).not.toContain("That commits you");
  });

  it("says nothing of a total it could not read on a cart add, and still says one it read", () => {
    const without = actPrompt({
      input: {
        session_id: "b1",
        commit: {
          site: "store.example",
          button: "Add to cart",
          total: "",
          check: "x",
        },
      },
    });
    expect(without).toBe(
      'Okay to press "Add to cart" on store.example? That only adds it to your cart: nothing is bought, and I\'ll press it once.'
    );
    const priced = actPrompt({
      input: {
        session_id: "b1",
        commit: {
          site: "store.example",
          button: "Add to cart",
          total: "₹3,092",
          check: "x",
        },
      },
    });
    expect(priced).toBe(
      'Okay to press "Add to cart" on store.example? The page shows a total of ₹3,092. That only adds it to your cart: nothing is bought, and I\'ll press it once.'
    );
    // Anything that is not a cart add still commits them, and says so.
    expect(
      actPrompt({
        input: {
          session_id: "b1",
          commit: {
            site: "store.example",
            button: "Buy Now",
            total: "",
            check: "x",
          },
        },
      })
    ).toBe(
      "Okay to press \"Buy Now\" on store.example? I can't read a total on the page, so check what it charges before you say yes. That commits you, and I'll press it once."
    );
  });
});

describe("founder access, N4: a real order after one bound yes at internal (RR3)", () => {
  it("asks once, bound to the site, the button, the total and the fee", async () => {
    state.n4 = true;
    on("Place order", reviewPage);
    const fields = askedWith(await gate({ action: "click" }));
    expect(fields).toMatchObject({
      site: "cradleworks.example",
      button: "Place order",
      total: "rs.9,347.00",
      fees: "convenience fee ₹49",
    });
    // With those fields copied exactly, it goes to them, and the question names the fee.
    expect(await gate({ action: "click", commit: fields })).toBe(
      "user-approval"
    );
    expect(
      actPrompt({
        input: {
          session_id: "b1",
          commit: fields,
        },
      })
    ).toBe(
      'Okay to press "Place order" on cradleworks.example? The page shows a total of Rs.9,347.00. It also shows these fees: convenience fee ₹49. That commits you, and I\'ll press it once.'
    );
  });

  it("refuses a yes whose fee is not the page's", async () => {
    state.n4 = true;
    on("Place order", reviewPage);
    const fields = fieldsSchema.parse(
      askedWith(await gate({ action: "click" }))
    );
    expect(
      deniedSchema.parse(
        await gate({ action: "click", commit: { ...fields, fees: "" } })
      ).reason
    ).toContain("The page does not show that");
  });
});

// C3's cold check: a label that is only a price had stopped counting as a press nobody can read,
// so a real site's "₹9,347.00" at the step before payment was asked and pressed on a yes (RV1).
describe("a label of an amount alone on a real site (RV1)", () => {
  it("is never pressed at the step before payment without N4, an arrow beside it or not", async () => {
    state.pass = false;
    for (const name of ["₹9,347.00", "₹9,347.00 →", "9,347"]) {
      on(name, reviewPage);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each label on its own.
      const verdict = await gate({ action: "click" });
      expect(deniedSchema.parse(verdict).reason).toContain(
        "stops at the last step before payment"
      );
    }
    expect(state.modelAsked).toBe(0);
  });

  it("with N4 open, is asked bound to the page as a press that may commit them", async () => {
    state.pass = false;
    state.n4 = true;
    on("₹9,347.00", reviewPage);
    const fields = askedWith(await gate({ action: "click" }));
    expect(fields).toMatchObject({
      site: "cradleworks.example",
      button: "₹9,347.00",
      total: "rs.9,347.00",
    });
    expect(await gate({ action: "click", commit: fields })).toBe(
      "user-approval"
    );
    expect(runOf("b1").pendingQuestion).toMatchObject({ named: false });
  });
});

describe("the trust floor at the real gate (GAP-29, RR6)", () => {
  it("asks before making an account, by name, even under their yes to the offer and with N4 open", async () => {
    state.n4 = true;
    on("Create account", cartPage);
    const fields = askedWith(await gate({ action: "click" }));
    expect(fields).toMatchObject({ button: "Create account" });
    expect(
      actPrompt({
        input: {
          session_id: "b1",
          commit: fields,
        },
      })
    ).toBe(
      'Okay to press "Create account" on cradleworks.example? That makes an account on cradleworks.example in your name. That commits you, and I\'ll press it once.'
    );
  });

  it("never resets a password on a real site without N4, and asks by name with it", async () => {
    on("Send reset link", "Forgot your password?\nEmail\nSend reset link");
    expect(await gate({ action: "click" })).toMatchObject({ type: "denied" });
    state.n4 = true;
    const fields = askedWith(await gate({ action: "click" }));
    expect(
      actPrompt({
        input: {
          session_id: "b1",
          commit: fields,
        },
      })
    ).toContain("That resets or changes your password on cradleworks.example.");
  });

  it("asks before ticking 'Create an account', and not before unticking it", async () => {
    state.n4 = true;
    on("Create an account for faster checkout", cartPage, { role: "checkbox" });
    expect(
      askedWith(await gate({ action: "check", checked: true }))
    ).toMatchObject({ button: "Create an account for faster checkout" });
    expect(await gate({ action: "check", checked: false })).toBe(
      "not-applicable"
    );
  });

  it("asks before changing a setting, on a settings page, with a plain Save", async () => {
    state.n4 = true;
    on("Save", "Login & security\nName\nEmail\nMobile number\nSave");
    expect(askedWith(await gate({ action: "click" }))).toMatchObject({
      button: "Save",
    });
  });
});
