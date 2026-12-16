/**
 * Acting and verifying in the worker's own tool (wave 3c L): `browser_act` judges each action by
 * what the page shows and what the site heard, names a cause, holds a press the site took against
 * its page so it is never sent again, and counts only what is not the page's state towards
 * looking at pixels. Against a fake page, so what reaches the browser is exactly what is checked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ActOutcome,
  BrowserPort,
  ElementTarget,
  Heard,
  PageAction,
  PageSnapshot,
  RungTried,
} from "@core/ports/browser";
import type * as WorkerModule from "@agent/lib/orchestration/worker";
import type * as EveContext from "eve/context";
import { toolContextFor } from "@tests/helpers/tool-context";
import type { RegisteredText } from "@core/ports/registered-text";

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

interface FakePage {
  url: string;
  text: string;
  targets: Record<string, ElementTarget>;
  /** What the next press is heard to send, and how the ladder delivered it. */
  heard: Heard | undefined;
  rungs: readonly RungTried[] | undefined;
  /** Changes the page after the act, a read later, as a slow site does. */
  laterText: string | undefined;
  /** What the page shows as soon as the act lands. */
  actedText: string | undefined;
  /** The page marks a region as an alert once the act lands (decision VC1). */
  actedAlert: boolean;
  alert: boolean;
  /** Whether the reading held every line the page shows (BA-LINES-FIELD). */
  whole: boolean;
  /** Where the act takes the tab worked in at once, as a redirect does (QB1). */
  actedUrl: string | undefined;
  /** Where the tab worked in is from the `laterFrom`th reading on, as a late new tab (QB1). */
  laterUrl: string | undefined;
  laterFrom: number;
}

const page: FakePage = {
  url: "http://book.example/settings",
  text: "Your saved places.",
  targets: {},
  heard: undefined,
  rungs: undefined,
  laterText: undefined,
  actedText: undefined,
  actedAlert: false,
  alert: false,
  whole: true,
  actedUrl: undefined,
  laterUrl: undefined,
  laterFrom: 0,
};
const acted: PageAction[] = [];
let reads = 0;

function snapshotOf(): PageSnapshot {
  reads += 1;
  const text =
    page.laterText !== undefined && reads > 2 ? page.laterText : page.text;
  if (page.laterUrl !== undefined && reads >= page.laterFrom) {
    page.url = page.laterUrl;
  }
  return {
    url: page.url,
    title: "Settings",
    text,
    // As every adapter that reads pages gives them: its lines, and whether it read them whole.
    lines: text,
    whole: page.whole,
    elements: Object.entries(page.targets).map(([ref, found]) => ({
      ref,
      role: found.role,
      name: found.name,
    })),
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
    fingerprint: `${page.url}|${text}`,
    tree: `${page.alert ? "|alert|\n" : ""}${text}`,
  };
}

const port: Partial<BrowserPort> = {
  observe: () => Promise.resolve(snapshotOf()),
  target: (_id, pointer) =>
    Promise.resolve(
      "ref" in pointer ? (page.targets[pointer.ref] ?? null) : null
    ),
  act: (_id, action): Promise<ActOutcome> => {
    acted.push(action);
    if (page.actedText !== undefined) page.text = page.actedText;
    if (page.actedUrl !== undefined) page.url = page.actedUrl;
    if (page.actedAlert) page.alert = true;
    return Promise.resolve({
      url: page.url,
      navigated: false,
      heard: page.heard,
      rungs: page.rungs,
      // Where the step took the tab, as the driver saw it (BW51).
      journey:
        page.actedUrl === undefined
          ? undefined
          : { act: 1, hops: [{ url: page.actedUrl, late: false }] },
    });
  },
};

/**
 * The decision layer's answer to whether a bound press's page confirms it (decision VC1): a fake
 * port that answers as told, records what it was asked, and can fail or be late.
 */
type DecidedAnswer =
  | { readonly value: string; readonly probability?: number }
  | "throw"
  | "late"
  | undefined;
interface Decided {
  answer: DecidedAnswer;
  readonly asked: string[];
}
const decided = vi.hoisted((): Decided => ({ answer: undefined, asked: [] }));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: port,
        llm: {
          decide: (
            request: {
              readonly questions: readonly {
                readonly id: string;
                readonly prompt: RegisteredText;
              }[];
            },
            ctl: { readonly signal: AbortSignal }
          ) => {
            const [question] = request.questions;
            if (question?.id !== "commit_confirmed") {
              return Promise.resolve({ answers: [] });
            }
            decided.asked.push(question.prompt.text);
            const { answer } = decided;
            if (answer === "throw") return Promise.reject(new Error("down"));
            if (answer === "late") {
              return new Promise((_resolve, reject) => {
                ctl.signal.addEventListener("abort", () => {
                  reject(new Error("late"));
                });
              });
            }
            return Promise.resolve({
              answers:
                answer === undefined
                  ? []
                  : [{ id: "commit_confirmed", ...answer }],
            });
          },
        },
        authorize: () => Promise.resolve({ outcome: "deny" }),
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
const evidence = vi.hoisted(() => ({ kinds: Array.of<string>() }));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    ...[, row]: Parameters<typeof WorkerModule.recordEvidence>
  ) => {
    evidence.kinds.push(row.kind);
    return Promise.resolve(`ev-${String(evidence.kinds.length)}`);
  },
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sayStatus: () => undefined,
  sendPicture: () => undefined,
}));

const { actPrompt, bindingNow, checkOf } =
  await import("@agent/subagents/browser-agent/lib/commit");
const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { endRun, runOf } =
  await import("@agent/subagents/browser-agent/lib/session");

const context = toolContextFor({ parentSessionId: "root-1" });

function target(
  name: string,
  extra: Partial<ElementTarget> = {}
): ElementTarget {
  return {
    role: "button",
    name,
    origin: "http://book.example",
    enabled: true,
    pageText: page.text,
    ...extra,
  };
}

const save = { session_id: "b1", action: "click", ref: "e1" } as const;
const tookIt: Heard = {
  requests: [
    { method: "POST", host: "book.example", kind: "fetch", status: 200 },
  ],
  consoleErrors: 0,
  pageErrors: 0,
};

beforeEach(() => {
  acted.length = 0;
  reads = 0;
  evidence.kinds.length = 0;
  endRun("b1");
  page.text = "Your saved places.";
  page.targets = { e1: target("Save this place") };
  page.heard = undefined;
  page.rungs = [{ rung: "dom", outcome: "delivered" }];
  page.laterText = undefined;
  page.actedText = undefined;
  page.actedAlert = false;
  page.alert = false;
  page.whole = true;
  page.url = "http://book.example/settings";
  page.actedUrl = undefined;
  page.laterUrl = undefined;
  page.laterFrom = 0;
  decided.answer = undefined;
  decided.asked.length = 0;
});

describe("a save the site took while the page stayed the same", () => {
  it("is confirmed by what the site heard, and never pressed a second time", async () => {
    page.heard = tookIt;
    const result = await browserAct.execute(save, context);
    expect(result).toMatchObject({
      results: [{ verification: "confirmed", cause: undefined }],
    });
    expect(JSON.stringify(result)).toContain("never press it again");
    await expect(browserAct.execute(save, context)).rejects.toThrow(
      "never pressed again"
    );
    expect(acted).toHaveLength(1);
    expect(runOf("b1").refuted).toBe(0);
  });

  it("was refuted with the page alone, before wave 3c L, and counted towards pixels", async () => {
    const result = await browserAct.execute(save, context);
    expect(result).toMatchObject({
      results: [{ verification: "refuted", cause: "missed" }],
    });
    expect(runOf("b1").refuted).toBe(1);
  });

  const confirmBooking = () => {
    page.targets = { e1: target("Confirm booking") };
    const now = bindingNow(page.targets.e1 ?? target(""), "Confirm booking");
    return {
      ...save,
      commit: {
        site: "book.example",
        button: "Confirm booking",
        total: now.total,
        check: checkOf(now),
      },
    };
  };

  it("leaves no receipt for a bound press only the site's answer speaks for (audit VA1)", async () => {
    // The site answered 200 and the page still shows the review: no confirmation shows, so
    // nothing may claim it was booked.
    page.heard = tookIt;
    page.text = "Review your table. Total $84.00";
    const result = await browserAct.execute(confirmBooking(), context);
    expect(evidence.kinds).not.toContain("receipt");
    expect(JSON.stringify(result)).toContain("never say it is booked");
    expect(JSON.stringify(result)).not.toContain('"receipt_id":"');
    await expect(browserAct.execute(confirmBooking(), context)).rejects.toThrow(
      "never pressed again"
    );
    expect(acted).toHaveLength(1);
  });

  it("leaves no receipt when a booking fails with a 200 and the page says so (audit VA1)", async () => {
    page.heard = tookIt;
    page.text = "Review your table. Total $84.00";
    page.laterText = "Sorry, that time is no longer available. Total $84.00";
    const step = confirmBooking();
    const result = await browserAct.execute(
      { ...step, expect: { text: "Booking confirmed" } },
      context
    );
    // Read again after the race, the page shows the error: refuted, whatever the site answered.
    expect(result).toMatchObject({
      results: [{ verification: "refuted", cause: "state" }],
    });
    expect(JSON.stringify(result)).toContain("did not go through");
    expect(evidence.kinds).not.toContain("receipt");
    expect(acted).toHaveLength(1);
  });

  // Recheck of VA1 (VB1): a commit press always has an expectation, derived from its yes.
  for (const [what, heard] of [
    ["with a 200 heard", tookIt],
    ["with nothing heard", undefined],
  ] as const) {
    for (const error of [
      "Sorry, that time is no longer available. Total $84.00",
      "Payment failed. Your card was declined. Total $84.00",
    ]) {
      it(`refutes a commit press with no expectation when the page turns into an error, ${what}: "${error.slice(0, 20)}"`, async () => {
        page.heard = heard;
        page.text = "Review your table. Total $84.00";
        const step = confirmBooking();
        page.actedText = error;
        const result = await browserAct.execute(step, context);
        expect(result).toMatchObject({
          results: [{ verification: "refuted", cause: "state" }],
          receipt_id: undefined,
        });
        expect(JSON.stringify(result)).toContain("never say it is booked");
        expect(evidence.kinds).not.toContain("receipt");
        await expect(
          browserAct.execute(confirmBooking(), context)
        ).rejects.toThrow(/never pressed (?:again|twice)/u);
        expect(acted).toHaveLength(1);
      });
    }
  }

  it("never confirms a commit press whose page changed without showing it done", async () => {
    page.text = "Review your table. Total $84.00";
    const step = confirmBooking();
    page.actedText = "Your table. Total $84.00. Add a note for the kitchen.";
    const result = await browserAct.execute(step, context);
    expect(result).toMatchObject({
      results: [{ verification: "inconclusive", cause: "missed" }],
    });
    expect(evidence.kinds).not.toContain("receipt");
  });

  it("never takes the model's own expectation alone for a commit press", async () => {
    page.text = "Review your table. Total $84.00";
    const step = confirmBooking();
    page.actedText = "Sorry, something went wrong. Your table. Total $84.00";
    const result = await browserAct.execute(
      { ...step, expect: { text: "Your table" } },
      context
    );
    expect(result).toMatchObject({
      results: [{ verification: "refuted", cause: "state" }],
    });
    expect(evidence.kinds).not.toContain("receipt");
  });

  it("makes a receipt for a commit press with no expectation when the page shows it done", async () => {
    decided.answer = { value: "succeeded", probability: 0.97 };
    page.text = "Review your table. Total $84.00";
    const step = confirmBooking();
    page.actedText = "Booking confirmed. Reference BK-5520. Total $84.00";
    const result = await browserAct.execute(step, context);
    expect(result).toMatchObject({
      results: [{ verification: "confirmed" }],
    });
    expect(evidence.kinds).toContain("receipt");
  });

  it("makes a receipt for a bound press when the page shows what it was for", async () => {
    decided.answer = { value: "succeeded", probability: 0.97 };
    page.heard = tookIt;
    page.text = "Review your table. Total $84.00";
    page.laterText = "Booking confirmed. Table for 2 at 8 pm.";
    const step = confirmBooking();
    const result = await browserAct.execute(
      { ...step, expect: { text: "Booking confirmed" } },
      context
    );
    expect(result).toMatchObject({
      results: [{ verification: "confirmed" }],
    });
    expect(evidence.kinds).toContain("receipt");
  });
});

describe("a bound press is confirmed only on positive proof (decision VC1)", () => {
  const confirmBooking = () => {
    page.targets = { e1: target("Confirm booking") };
    const now = bindingNow(page.targets.e1 ?? target(""), "Confirm booking");
    return {
      ...save,
      commit: {
        site: "book.example",
        button: "Confirm booking",
        total: now.total,
        check: checkOf(now),
      },
    };
  };
  const pressOnto = async (shown: string) => {
    page.text = "Review your table. Total $84.00";
    const step = confirmBooking();
    page.actedText = shown;
    return browserAct.execute(step, context);
  };
  const unconfirmed = (result: Awaited<ReturnType<typeof pressOnto>>) => {
    expect(evidence.kinds).not.toContain("receipt");
    expect(result).toMatchObject({
      receipt_id: undefined,
      stage: { stage: "unconfirmed", pressed: "Confirm booking" },
    });
    expect(JSON.stringify(result)).toContain(
      "couldn't confirm it went through"
    );
    expect(JSON.stringify(result)).toContain("Never say it is booked or paid");
    expect(acted).toHaveLength(1);
  };

  for (const [what, answer] of [
    ["answers unclear", { value: "unclear", probability: 0.9 }],
    ["answers failed", { value: "failed", probability: 0.9 }],
    ["is only fairly sure", { value: "succeeded", probability: 0.6 }],
    ["answers nothing", undefined],
    ["fails", "throw"],
    ["is late", "late"],
  ] as const) {
    // "is late" took 3,005 ms at the gate's own load, on the 5 s default; the others 2 to 4 ms (B2T3, 2026-11-19).
    it(
      `leaves a done-looking page unconfirmed when the decision layer ${what}`,
      { timeout: 15_000 },
      async () => {
        decided.answer = answer;
        const result = await pressOnto(
          "Booking confirmed. Reference BK-5520. Total $84.00"
        );
        unconfirmed(result);
        expect(decided.asked).toHaveLength(1);
        await expect(
          browserAct.execute(confirmBooking(), context)
        ).rejects.toThrow(/never pressed (?:again|twice)/u);
        expect(acted).toHaveLength(1);
      }
    );
  }

  // The final recheck's four failed checkouts, each judged confirmed with a receipt by the word
  // lists. Their words now reach the decision layer, which reads them as failed.
  for (const shown of [
    "Your payment was not successful. Please use a different card.",
    "There was a problem with your order #40412. It could not be placed.",
    "Ihre Buchung wurde nicht bestätigt. Bitte versuchen Sie es erneut.",
    "Booking error: the hotel rejected the request. Booking ID BK-1234.",
  ]) {
    it(`writes no receipt for "${shown.slice(0, 32)}"`, async () => {
      decided.answer = { value: "failed", probability: 0.96 };
      const result = await pressOnto(shown);
      unconfirmed(result);
      expect(JSON.stringify(result)).toContain(shown.split(".")[0] ?? shown);
    });
  }

  it("never asks the decision layer when code already sees a failure, and quotes the page", async () => {
    decided.answer = { value: "succeeded", probability: 0.99 };
    const result = await pressOnto(
      "Sorry, that time is no longer available. Total $84.00"
    );
    unconfirmed(result);
    expect(decided.asked).toHaveLength(0);
    expect(result).toMatchObject({
      stage: {
        page_says: "Sorry, that time is no longer available. Total $84.00",
      },
    });
  });

  it("is not confirmed past an alert the page newly shows, whatever the decision layer says", async () => {
    decided.answer = { value: "succeeded", probability: 0.99 };
    page.actedAlert = true;
    unconfirmed(await pressOnto("Booking confirmed. Reference BK-5520."));
    expect(decided.asked).toHaveLength(0);
  });

  it("is not confirmed past a write the site refused, whatever the page and the decision layer say", async () => {
    decided.answer = { value: "succeeded", probability: 0.99 };
    page.heard = {
      ...tookIt,
      requests: [
        { method: "POST", host: "book.example", kind: "fetch", status: 402 },
      ],
    };
    unconfirmed(await pressOnto("Booking confirmed. Reference BK-5520."));
    expect(evidence.kinds).toContain("stage");
  });

  it("asks over the page it left and what the press brought, and keeps a confirmed stage with the receipt", async () => {
    decided.answer = { value: "succeeded", probability: 0.97 };
    const result = await pressOnto(
      "Booking confirmed. Reference BK-5520. Total $84.00"
    );
    expect(evidence.kinds).toContain("receipt");
    expect(evidence.kinds).toContain("stage");
    expect(result).toMatchObject({
      stage: { stage: "confirmed", merchant: "book.example" },
    });
    expect(decided.asked[0]).toContain(
      "<added>\nBooking confirmed. Reference BK-5520"
    );
  });

  const itinerary = Array.from({ length: 400 }, (_, index) => {
    const leg = String(index + 1);
    return `Leg ${leg}: DEL to SYD, seat ${leg}A, meal included.`;
  }).join("\n");
  for (const ending of [
    "Payment: unsuccessful. Update your card to keep this booking.",
    "Your card has not been charged yet; these tickets are not valid until payment goes through.",
    "The operator could not issue these tickets. Nothing was charged.",
  ]) {
    it(`never confirms a page longer than the question reads: ${ending} (VC3)`, async () => {
      decided.answer = { value: "succeeded", probability: 0.98 };
      unconfirmed(
        await pressOnto(`Thank you for your order!\n${itinerary}\n${ending}`)
      );
      expect(decided.asked).toHaveLength(0);
    });
  }
});

/** A site's own menu, a line an item, around what a press changes. */
const chrome = (lines: number) =>
  Array.from(
    { length: lines },
    (_, index) => `Menu item ${String(index + 1)}: rooms, deals and gifts`
  ).join("\n");

describe("a bound press's page, read by its lines (BA-LINES-FIELD, decision BB1)", () => {
  const confirmBooking = () => {
    page.targets = { e1: target("Confirm booking") };
    const now = bindingNow(page.targets.e1 ?? target(""), "Confirm booking");
    return {
      ...save,
      commit: {
        site: "book.example",
        button: "Confirm booking",
        total: now.total,
        check: checkOf(now),
      },
    };
  };
  it("asks over what the press brought and nothing of the site's own lines around it", async () => {
    decided.answer = { value: "succeeded", probability: 0.97 };
    page.text = `${chrome(40)}\nReview your table. Total $84.00\n${chrome(40)}`;
    const step = confirmBooking();
    page.actedText = `${chrome(40)}\nBooking confirmed. Reference BK-5520.\n${chrome(40)}`;
    const result = await browserAct.execute(step, context);
    expect(result).toMatchObject({ results: [{ verification: "confirmed" }] });
    expect(decided.asked[0]).toContain(
      "<added>\nBooking confirmed. Reference BK-5520.\n</added>"
    );
    expect(evidence.kinds).toContain("receipt");
    expect(runOf("b1").confirmSkipped).toBeUndefined();
  });

  it("never asks about a page whose reading was not whole, and counts why, whatever it shows", async () => {
    decided.answer = { value: "succeeded", probability: 0.99 };
    page.text = "Review your table. Total $84.00";
    const step = confirmBooking();
    page.actedText = "Booking confirmed. Reference BK-5520. Total $84.00";
    page.whole = false;
    const result = await browserAct.execute(step, context);
    expect(decided.asked).toHaveLength(0);
    expect(evidence.kinds).not.toContain("receipt");
    expect(JSON.stringify(result)).toContain(
      "couldn't confirm it went through"
    );
    expect(runOf("b1").confirmSkipped).toBe("too_long");
    expect(acted).toHaveLength(1);
  });

  it("never asks when what the press brought is longer than the question reads, and counts why", async () => {
    decided.answer = { value: "succeeded", probability: 0.99 };
    page.text = "Review your table. Total $84.00";
    const step = confirmBooking();
    page.actedText = `Booking confirmed. Reference BK-5520.\n${chrome(120)}`;
    await browserAct.execute(step, context);
    expect(decided.asked).toHaveLength(0);
    expect(evidence.kinds).not.toContain("receipt");
    expect(runOf("b1").confirmSkipped).toBe("added_too_long");
  });

  it("quotes the line the press brought, not the page's first line", async () => {
    decided.answer = { value: "unclear", probability: 0.9 };
    page.text = `${chrome(3)}\nReview your table. Total $84.00`;
    const step = confirmBooking();
    page.actedText = `${chrome(3)}\nYour table is held for 10 minutes. Complete payment to finish.`;
    const result = await browserAct.execute(step, context);
    expect(result).toMatchObject({
      stage: {
        stage: "unconfirmed",
        page_says:
          "Your table is held for 10 minutes. Complete payment to finish",
      },
    });
  });
});

describe("a cause on every verdict", () => {
  it("calls a write the site refused the page's state, not a reason to look at pixels", async () => {
    page.heard = {
      ...tookIt,
      requests: [
        { method: "POST", host: "book.example", kind: "fetch", status: 422 },
      ],
    };
    const result = await browserAct.execute(save, context);
    expect(result).toMatchObject({
      results: [{ verification: "refuted", cause: "state" }],
    });
    expect(JSON.stringify(result)).toContain("The site refused it (422)");
    expect(runOf("b1").refuted).toBe(0);
  });

  it("reads a race again after a wider wait, confirms what then shows, and never presses again", async () => {
    page.heard = {
      ...tookIt,
      requests: [{ method: "POST", host: "book.example", kind: "fetch" }],
    };
    page.laterText = "Saved. Your saved places.";
    const result = await browserAct.execute(save, context);
    expect(result).toMatchObject({
      results: [{ verification: "confirmed" }],
    });
    expect(acted).toHaveLength(1);
  });

  it("leaves a race that shows nothing inconclusive, and holds it against its page", async () => {
    page.heard = {
      ...tookIt,
      requests: [{ method: "POST", host: "book.example", kind: "fetch" }],
    };
    const result = await browserAct.execute(save, context);
    expect(result).toMatchObject({
      results: [{ verification: "inconclusive", cause: "race" }],
    });
    await expect(browserAct.execute(save, context)).rejects.toThrow(
      "never pressed again"
    );
    expect(acted).toHaveLength(1);
  });

  it("says a press no rung could deliver was dropped, and one covered everywhere is the page's state", async () => {
    page.rungs = [
      { rung: "dom", outcome: "unreachable" },
      { rung: "input", outcome: "unreachable" },
      { rung: "point", outcome: "unreachable" },
    ];
    expect(await browserAct.execute(save, context)).toMatchObject({
      results: [{ verification: "refuted", cause: "dropped" }],
    });
    endRun("b1");
    page.rungs = [
      { rung: "dom", outcome: "covered" },
      { rung: "point", outcome: "covered" },
    ];
    expect(await browserAct.execute(save, context)).toMatchObject({
      results: [{ verification: "refuted", cause: "state" }],
    });
    expect(runOf("b1").refuted).toBe(0);
  });

  it("counts a beacon and another site's post as nothing heard", async () => {
    page.heard = {
      requests: [
        { method: "POST", host: "book.example", kind: "other", status: 204 },
        { method: "POST", host: "tracker.example", kind: "fetch", status: 200 },
      ],
      consoleErrors: 1,
      pageErrors: 0,
    };
    const result = await browserAct.execute(save, context);
    expect(result).toMatchObject({
      results: [{ verification: "refuted", cause: "missed" }],
    });
    expect(JSON.stringify(result)).toContain("1 script error");
  });
});

describe("a press that hands a booking on to the seller's own site (QB1)", () => {
  const handOn = (name: string, nearText?: string) => {
    page.url = "http://compare.example/crossing";
    page.text =
      "Ferry, Harbourtown to Isle Point. Book with Bluewave Ferries €48";
    const pressed = target(name, {
      origin: "http://compare.example",
      pageText: page.text,
    });
    page.targets = {
      e1: nearText === undefined ? pressed : { ...pressed, nearText },
    };
    const now = bindingNow(page.targets.e1 ?? target(""), name);
    return {
      ...save,
      commit: {
        site: "compare.example",
        button: name,
        total: now.total,
        check: checkOf(now),
      },
    };
  };
  /** What a press left, as facts, so each case says what it expects in one place. */
  const leftBy = (said: string, seller: string) => {
    return {
      unconfirmedSaid: said.includes("couldn't confirm it went through"),
      handedOnSaid: said.includes(`handed the booking on to ${seller}`),
      // What the page did not show is never said as a fact (QZ1).
      nothingBookedSaid: /Nothing (?:is|was) booked or paid/u.test(said),
      stageUnconfirmed: said.includes('"stage":"unconfirmed"'),
      receipt: evidence.kinds.includes("receipt"),
      // The seller's page is read for a booking or a payment, as any bound press's is (QZ1).
      confirmationAsked: decided.asked.length,
      presses: acted.length,
      sellerIsTheJobs: runOf("b1").passSites?.includes(seller) === true,
    };
  };
  /** The decision layer's reading that the seller's page is not yet finished (QY1). */
  const unfinishedRead = { value: "unclear", probability: 0.92 };
  const wentOn = {
    unconfirmedSaid: false,
    handedOnSaid: true,
    nothingBookedSaid: false,
    stageUnconfirmed: false,
    receipt: false,
    confirmationAsked: 1,
    presses: 1,
    sellerIsTheJobs: true,
  };

  it("asks in calm words that say what pressing does", () => {
    const step = handOn("Continue to book with Bluewave Ferries for 48 euros");
    const asked = actPrompt({ input: step });
    expect(asked).toBe(
      "Okay to press \"Continue to book with Bluewave Ferries for 48 euros\" on compare.example? The page shows a total of €48. I can't read the day, time or party on the page, so check them before you say yes. That should take you on to Bluewave Ferries, but it may commit you, so I'll press it once."
    );
  });

  // QZ1: leaving the site says only where the browser went, never what the press did there.
  const pressedOntoPaid = async (answer: DecidedAnswer) => {
    const step = handOn("Book now with Bluewave Ferries for 48 euros");
    page.actedUrl = "http://bluewave.example/done";
    page.actedText =
      "Bluewave Ferries. Booking confirmed. Paid €48 with your saved card.";
    decided.answer = answer;
    const said = JSON.stringify(await browserAct.execute(step, context));
    return {
      handedOnSaid: said.includes("handed the booking on"),
      nothingBookedSaid: /Nothing (?:is|was) booked or paid/u.test(said),
      unconfirmedSaid: said.includes("couldn't confirm it went through"),
      receipt: evidence.kinds.includes("receipt"),
      confirmationAsked: decided.asked.length,
      presses: acted.length,
    };
  };

  it("keeps a receipt where the seller's page reads as done", async () => {
    expect(
      await pressedOntoPaid({ value: "succeeded", probability: 0.98 })
    ).toEqual({
      handedOnSaid: false,
      nothingBookedSaid: false,
      unconfirmedSaid: false,
      receipt: true,
      confirmationAsked: 1,
      presses: 1,
    });
  });

  it("says it couldn't confirm, never that nothing was booked, where done words are newly on an unsure page", async () => {
    expect(await pressedOntoPaid(undefined)).toEqual({
      handedOnSaid: false,
      nothingBookedSaid: false,
      unconfirmedSaid: true,
      receipt: false,
      confirmationAsked: 1,
      presses: 1,
    });
  });

  // QY1: only the reading, given in time, that the seller's page is not yet finished hands it on.
  const pressedOntoSeller = async (pageText: string, answer: DecidedAnswer) => {
    const step = handOn("Book now with Bluewave Ferries for 48 euros");
    page.actedUrl = "http://bluewave.example/trip";
    page.actedText = pageText;
    decided.answer = answer;
    const said = JSON.stringify(await browserAct.execute(step, context));
    const left = leftBy(said, "bluewave.example");
    return {
      handedOnSaid: left.handedOnSaid,
      unconfirmedSaid: left.unconfirmedSaid,
      stageUnconfirmed: left.stageUnconfirmed,
      receipt: left.receipt,
      presses: left.presses,
    };
  };
  const leftUnconfirmed = {
    handedOnSaid: false,
    unconfirmedSaid: true,
    stageUnconfirmed: true,
    receipt: false,
    presses: 1,
  };

  it.each([
    [
      "in Japanese, read unsure",
      "Bluewave Ferries。予約が確定しました。保存済みのカードで48ユーロをお支払いいただきました。",
      undefined,
    ],
    [
      "in Korean, read late",
      "Bluewave Ferries. 예약이 확정되었습니다. 저장된 카드로 48유로가 결제되었습니다.",
      "late" as const,
    ],
    [
      "with a profile nudge, read unsure",
      "Bluewave Ferries. Booking confirmed. Paid €48 with your saved card. Complete your profile for faster checkout next time.",
      undefined,
    ],
    [
      "that the reading was not sure is unfinished",
      "Bluewave Ferries. Your crossing, €48. Passenger details next.",
      { value: "unclear", probability: 0.5 },
    ],
    [
      "that the reading failed on",
      "Bluewave Ferries. Your crossing, €48. Passenger details next.",
      "throw" as const,
    ],
  ])(
    "says it couldn't confirm, and keeps the stage, for a seller's page %s (QY1)",
    async (_case, pageText, answer) => {
      expect(await pressedOntoSeller(pageText, answer)).toEqual(
        leftUnconfirmed
      );
    }
  );

  it("never hands on a seller's page that says it was paid, though the reading calls it unfinished (QY1)", async () => {
    expect(
      await pressedOntoSeller(
        "Bluewave Ferries. Booking confirmed. Paid €48 with your saved card. Complete your profile for faster checkout next time.",
        unfinishedRead
      )
    ).toEqual(leftUnconfirmed);
  });

  it("keeps a receipt where only the reading confirms the seller's page (QY1)", async () => {
    expect(
      await pressedOntoSeller(
        "Bluewave Ferries。予約が確定しました。保存済みのカードで48ユーロをお支払いいただきました。",
        { value: "succeeded", probability: 0.97 }
      )
    ).toMatchObject({ handedOnSaid: false, receipt: true, presses: 1 });
  });

  it("says a seller's page the reading calls failed did not go through, never handed on (QY1)", async () => {
    const left = await pressedOntoSeller(
      "Bluewave Ferries. Your crossing, €48. Passenger details next.",
      { value: "failed", probability: 0.95 }
    );
    expect(left).toMatchObject({
      handedOnSaid: false,
      receipt: false,
      presses: 1,
    });
  });

  it('reads no seller in "Book now with us"', async () => {
    const step = handOn("Book now with us");
    page.actedUrl = "http://hotel-engine.example/pay";
    page.actedText = "Room 4, two nights, €310. Card details next.";
    const said = JSON.stringify(await browserAct.execute(step, context));
    expect(said).not.toContain("handed the booking on");
    expect(said).toContain("couldn't confirm it went through");
    expect(runOf("b1").passSites ?? []).toEqual([]);
  });

  it("never makes a site the job's from a press they were not asked about (QZ2)", async () => {
    page.url = "http://compare.example/crossing";
    page.text = "Ferry, Harbourtown to Isle Point.";
    page.targets = {
      e1: target("View deal", {
        origin: "http://compare.example",
        pageText: page.text,
        nearText: "Book with Gull Lines",
      }),
    };
    page.actedUrl = "http://gull-lines.example/trip";
    // No screen read this page, so nothing proves the press's line was read: it is not stayed on
    // there either (BW33).
    await expect(
      browserAct.execute({ ...save }, context)
    ).rejects.toMatchObject({ name: "stop.unread_link" });
    expect(runOf("b1").passSites ?? []).toEqual([]);
    expect(runOf("b1").followedSites ?? []).toEqual([]);
  });

  it("goes on when the press takes the same tab there by a redirect", async () => {
    const step = handOn("Continue to book with Bluewave Ferries for 48 euros");
    decided.answer = unfinishedRead;
    page.actedUrl = "http://bluewave.example/checkout";
    page.actedText =
      "Bluewave Ferries. Your crossing, €48. Passenger details next.";
    expect(
      leftBy(
        JSON.stringify(await browserAct.execute(step, context)),
        "bluewave.example"
      )
    ).toEqual(wentOn);
  });

  it("goes on when the seller's tab opens a moment after the press", async () => {
    const step = handOn("Continue to book with Bluewave Ferries for 48 euros");
    decided.answer = unfinishedRead;
    page.laterUrl = "http://bluewave.example/checkout";
    page.laterText =
      "Bluewave Ferries. Your crossing, €48. Passenger details next.";
    // The reading before, the one after the press, then two more while it waits.
    page.laterFrom = 4;
    expect(
      leftBy(
        JSON.stringify(await browserAct.execute(step, context)),
        "bluewave.example"
      )
    ).toEqual(wentOn);
  });

  it('goes on to the airline in the same job after an approved "Book with IndiGo" on a flight search\'s booking options (C3, 28)', async () => {
    // The acceptance run never left the flight search: the instructions sent the airline's
    // link back for a next job no code started (QB1 makes it this job's).
    page.url = "https://flights.example/travel/flights/booking";
    page.text =
      "Delhi to Sydney. Booking options. Book with IndiGo $421. Book with Qantas $455.";
    const name = "Book with IndiGo";
    page.targets = {
      e1: target(name, {
        origin: "https://flights.example",
        pageText: page.text,
      }),
    };
    const now = bindingNow(page.targets.e1 ?? target(""), name);
    const step = {
      ...save,
      commit: {
        site: "flights.example",
        button: name,
        total: now.total,
        check: checkOf(now),
      },
    };
    expect(actPrompt({ input: step })).toContain(
      "That should take you on to IndiGo, but it may commit you, so I'll press it once."
    );
    decided.answer = unfinishedRead;
    page.actedUrl = "https://indigo.example/booking/passengers";
    page.actedText = "IndiGo. Delhi to Sydney, $421. Passenger details next.";
    expect(
      leftBy(
        JSON.stringify(await browserAct.execute(step, context)),
        "indigo.example"
      )
    ).toEqual(wentOn);
  });

  it("goes on from a bare Continue beside the seller's own line", async () => {
    const step = handOn("Continue", "Book with Gull Lines €52");
    decided.answer = unfinishedRead;
    page.actedUrl = "http://gull-lines.example/trip";
    page.actedText = "Gull Lines. Your trip, €52. Who's travelling?";
    expect(
      leftBy(
        JSON.stringify(await browserAct.execute(step, context)),
        "gull-lines.example"
      )
    ).toEqual(wentOn);
  });

  it("still says it couldn't confirm a seller's press that stayed on the comparison site", async () => {
    const step = handOn("Continue to book with Bluewave Ferries for 48 euros");
    const result = await browserAct.execute(step, context);
    expect(JSON.stringify(result)).toContain(
      "couldn't confirm it went through"
    );
    expect(evidence.kinds).not.toContain("receipt");
    expect(acted).toHaveLength(1);
  });

  it("never reads a booking press that leaves the site as a hand-on", async () => {
    page.url = "http://book.example/review";
    page.text = "Review your table. Total $84.00";
    page.targets = { e1: target("Confirm booking") };
    const now = bindingNow(page.targets.e1 ?? target(""), "Confirm booking");
    page.actedUrl = "http://pay.example/done";
    const result = await browserAct.execute(
      {
        ...save,
        commit: {
          site: "book.example",
          button: "Confirm booking",
          total: now.total,
          check: checkOf(now),
        },
      },
      context
    );
    expect(JSON.stringify(result)).not.toContain("handed the booking on");
    expect(JSON.stringify(result)).toContain(
      "couldn't confirm it went through"
    );
  });
});
