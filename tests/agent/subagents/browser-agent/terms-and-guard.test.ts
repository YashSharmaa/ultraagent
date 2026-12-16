/**
 * Builder F's gate fixes of fix round 1, through the worker's real gate (`actGate`, by `listGate`)
 * on a fake browser port and a fake decision model, at $0. Made-up sites and people.
 *
 * - F05, decision KF1: a fare's change and cancel terms, read off a fare-rules panel earlier in the
 *   run or off the final page, are named in the question and bound, so terms that changed after
 *   the yes press nothing.
 * - F05, BA-HOLD-TIMEOUT: the upload, vault and Link gates hold the browser for their answer.
 * - The per-step action guard, decision KF3: a booking whose summary contradicts the party, time or
 *   day they asked is not pressed unasked under an earlier yes, and its question names the
 *   difference; and the decision model, outside the browsing model, has to read a press that goes
 *   unasked as doing what they asked, or they are asked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as EveContext from "eve/context";
import type { ElementTarget } from "@core/ports/browser";
import type { AccessScope } from "@shared/identity/access-scope";
import type { ActRequest } from "@agent/subagents/browser-agent/lib/commit";
import { orderBoundOf } from "@core/browser/commit";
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

interface World {
  /** The element each ref is, as the port reads it. */
  targets: Record<string, ElementTarget>;
  /** Each hold the port was asked for: the browser and until when. */
  holds: { id: string; until: number }[];
  /** What the decision model says to the guard's question, and how often it was asked. */
  guard: "yes" | "no" | "fails";
  guardAsked: number;
  /** What they asked, as the job's record holds it. */
  asked: string;
}
const world = vi.hoisted((): World => ({
  targets: {},
  holds: [],
  guard: "yes",
  guardAsked: 0,
  asked: "",
}));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: {
          target: (_id: string, at: { readonly ref: string }) =>
            Promise.resolve(world.targets[at.ref] ?? null),
          hold: (id: string, until: number) => {
            world.holds.push({ id, until });
            return Promise.resolve();
          },
        },
        llm: {
          decide: (request: {
            readonly questions: readonly { readonly id: string }[];
          }) => {
            const [question] = request.questions;
            if (question?.id !== "press_matches_ask") {
              return Promise.resolve({ answers: [] });
            }
            world.guardAsked += 1;
            if (world.guard === "fails") {
              return Promise.reject(new Error("the decision layer is down"));
            }
            return Promise.resolve({
              answers: [
                {
                  id: "press_matches_ask",
                  value: world.guard === "yes",
                  probability: world.guard === "yes" ? 0.97 : 0.04,
                },
              ],
            });
          },
        },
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
  requireOwnedBrowserSession: (_scope: AccessScope, sessionId: string) =>
    Promise.resolve({ sessionId, createdAt: "2026-11-14T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
  // Test sites: a bound press goes once they say yes (RV1).
  commitRefusalOn: () => Promise.resolve(undefined),
  moneyLastMileOpen: () => Promise.resolve(false),
}));
vi.mock("@agent/subagents/browser-agent/lib/offer-pass", () => ({
  passCoversPress: () => Promise.resolve(false),
  notePassReached: () => undefined,
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve("ev-1"),
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/circles/approvals", () => ({
  secondYesForPress: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({
    taskId: "task-1",
    market: "us",
    subjectHash: "subject-1",
    traceId: "trace-1",
    attempt: 1,
  }),
}));
// The job's conversation and first turn hold no screen verdict here (R3BY1).
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<object>()),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({ request: world.asked, assignment: "Book it." }),
  evidenceOfTask: () => Promise.resolve([]),
}));

const { actPrompt, answeredHolding, askedHolding, listGate } =
  await import("@agent/subagents/browser-agent/lib/commit");
const { runOf, startRun, updateRun } =
  await import("@agent/subagents/browser-agent/lib/session");

let calls = 0;
function gate(input: ActRequest) {
  calls += 1;
  const callId = `call-${String(calls)}`;
  return {
    callId,
    answer: listGate({
      ...toolContextFor({ parentSessionId: "root-1", callId }),
      abortSignal: new AbortController().signal,
      toolName: "browser_act",
      toolInput: { action: "click", ...input },
    }),
  };
}

const fieldsSchema = z.object({
  site: z.string(),
  button: z.string(),
  total: z.string(),
  check: z.string(),
  fees: z.string().optional(),
  terms: z.string().optional(),
  booked: z.array(z.string()).optional(),
});

/** The commit fields a press was sent back with. */
async function fieldsOf(id: string, ref: string) {
  const sent = await gate({ session_id: id, ref }).answer;
  const reason = z.object({ reason: z.string() }).parse(sent).reason;
  const fields = /commit: (\{.*\}), copied exactly/u.exec(reason)?.[1];
  if (fields === undefined) throw new Error(`no fields in: ${reason}`);
  return { fields: fieldsSchema.parse(JSON.parse(fields)), reason };
}

function button(
  name: string,
  pageText: string,
  origin = "https://fly.example"
): ElementTarget {
  return { role: "button", name, origin, enabled: true, pageText };
}

const farePanel =
  "Fare rules\nCancellation: Non-refundable\nChanges: Allowed for a fee of USD 75 plus any fare difference\nClose";
const reviewPage =
  "Review your trip\nSYD to MEL · Fri 20 Nov\n1 adult\nBase fare\nUSD $80.00\nTaxes\nUSD $14.00\nTotal\nUSD $94.00\nPay now";

beforeEach(() => {
  world.targets = {};
  world.holds = [];
  world.guard = "yes";
  world.guardAsked = 0;
  world.asked = "";
});

describe("a fare's change and cancel terms in its question (F05, KF1)", () => {
  it("names the terms read on the fare-rules panel, binds them, and presses nothing once they change", async () => {
    const id = "fare-1";
    startRun(id, "fly.example");
    world.targets = {
      close: button("Close", farePanel),
      pay: button("Pay now", reviewPage),
    };
    // A press on the fare-rules panel: plain navigation, and its terms are kept for the site.
    expect(await gate({ session_id: id, ref: "close" }).answer).toBe(
      "not-applicable"
    );
    const { fields } = await fieldsOf(id, "pay");
    expect(fields.terms).toBe(
      "Cancellation: Non-refundable; Changes: Allowed for a fee of USD 75 plus any fare difference"
    );
    expect(fields.total).toBe("$94.00");
    const asked = gate({ session_id: id, ref: "pay", commit: fields });
    expect(await asked.answer).toBe("user-approval");
    expect(
      actPrompt({
        input: { session_id: id, action: "click", commit: fields },
        callId: asked.callId,
      })
    ).toContain(
      "Its change and cancel terms: Cancellation: Non-refundable; Changes: Allowed for a fee of USD 75 plus any fare difference."
    );
    // Terms dropped from the yes, or terms that changed since, are a different yes.
    const { terms: _dropped, ...withoutTerms } = fields;
    expect(
      await gate({ session_id: id, ref: "pay", commit: withoutTerms }).answer
    ).toMatchObject({ type: "denied" });
    world.targets.pay = button(
      "Pay now",
      `Cancellation: Refundable for a fee of USD 40\n${reviewPage}`
    );
    expect(
      await gate({ session_id: id, ref: "pay", commit: fields }).answer
    ).toMatchObject({ type: "denied" });
  });
});

describe("the gates that hold the browser for their answer (F05, BA-HOLD-TIMEOUT)", () => {
  it("holds the named browser for the answer window, and asks", async () => {
    const policy = askedHolding<{ readonly browserSessionId: string }>(
      (input) => input.browserSessionId
    );
    const before = Date.now();
    expect(
      await policy({
        ...toolContextFor({ parentSessionId: "root-1" }),
        abortSignal: new AbortController().signal,
        toolName: "fill_from_vault",
        toolInput: { browserSessionId: "vault-1" },
      })
    ).toBe("user-approval");
    expect(world.holds).toHaveLength(1);
    expect(world.holds[0]?.id).toBe("vault-1");
    // Past the browser's 10-minute idle.
    expect(world.holds[0]?.until ?? 0).toBeGreaterThan(before + 10 * 60_000);
  });

  // The release that known-issues names beside the hold had no test (cold audit r58).
  it("gives the browser back its own idle time once they answer", async () => {
    const context = {
      ...toolContextFor({ parentSessionId: "root-1" }),
      abortSignal: new AbortController().signal,
      toolName: "fill_from_vault",
      toolInput: { browserSessionId: "vault-2" },
    };
    await askedHolding<{ readonly browserSessionId: string }>(
      (input) => input.browserSessionId
    )(context);
    expect(world.holds.at(-1)?.until ?? 0).toBeGreaterThan(Date.now());
    await answeredHolding(context, "vault-2");
    expect(world.holds.at(-1)).toEqual({ id: "vault-2", until: 0 });
  });
});

const tablePage = (party: string, time: string) =>
  `Your table at Harbour Kitchen\nFri 20 Nov · ${time}\n${party}\nBooking fee\nTotal $20.00\nConfirm booking`;

/** A run whose details question covered the final press, at this total and this slot. */
function coveredRun(id: string, booked: readonly string[]) {
  startRun(id, "tables.example");
  updateRun(id, (run) => ({
    ...run,
    bookAt: { site: "tables.example", total: "$20.00", booked },
  }));
}

describe("the per-step action guard (KF3)", () => {
  it("presses a covered booking that matches their ask only once the decision model reads it as theirs", async () => {
    world.asked = "Book a table for two at 7pm on Friday at Harbour Kitchen";
    const id = "guard-1";
    world.targets = {
      confirm: button(
        "Confirm booking",
        tablePage("2 guests", "7:00 PM"),
        "https://tables.example"
      ),
    };
    coveredRun(id, []);
    const { fields } = await fieldsOf(id, "confirm");
    updateRun(id, (run) => ({
      ...run,
      bookAt: {
        site: "tables.example",
        total: "$20.00",
        booked: fields.booked,
        // The fees and terms the details question named, as share_details now keeps them (C3F5),
        // and the order's lines it was asked over (BW61).
        shown: {
          fees: fields.fees ?? "",
          terms: fields.terms ?? "",
          repeat: "",
          order: orderBoundOf(tablePage("2 guests", "7:00 PM")),
        },
      },
    }));
    expect(
      await gate({ session_id: id, ref: "confirm", commit: fields }).answer
    ).toBe("not-applicable");
    expect(world.guardAsked).toBe(1);
  });

  it.each(["no", "fails"] as const)(
    "asks them when the decision model says %s, never presses unasked",
    async (guard) => {
      world.asked = "Book a table for two at 7pm on Friday at Harbour Kitchen";
      world.guard = guard;
      const id = `guard-${guard}`;
      coveredRun(id, []);
      world.targets = {
        confirm: button(
          "Confirm booking",
          tablePage("2 guests", "7:00 PM"),
          "https://tables.example"
        ),
      };
      const { fields } = await fieldsOf(id, "confirm");
      updateRun(id, (run) => ({
        ...run,
        bookAt: {
          site: "tables.example",
          total: "$20.00",
          booked: fields.booked,
          shown: {
            fees: fields.fees ?? "",
            terms: fields.terms ?? "",
            repeat: "",
            order: orderBoundOf(tablePage("2 guests", "7:00 PM")),
          },
        },
      }));
      expect(
        await gate({ session_id: id, ref: "confirm", commit: fields }).answer
      ).toBe("user-approval");
      expect(world.guardAsked).toBe(1);
    }
  );

  it("asks, naming the difference, when the page books another party and time than they asked", async () => {
    world.asked = "Book a table for two at 7pm on Friday at Harbour Kitchen";
    const id = "guard-conflict";
    coveredRun(id, []);
    world.targets = {
      confirm: button(
        "Confirm booking",
        tablePage("4 guests", "8:00 PM"),
        "https://tables.example"
      ),
    };
    const { fields, reason } = await fieldsOf(id, "confirm");
    expect(reason).toContain(
      "You asked for 2 people at 7 pm, and this is for 4 people at 8 pm."
    );
    // Their earlier yes named this very slot, and still the guard asks.
    updateRun(id, (run) => ({
      ...run,
      bookAt: {
        site: "tables.example",
        total: "$20.00",
        booked: fields.booked,
        // The fees and terms the details question named, as share_details now keeps them (C3F5).
        shown: {
          fees: fields.fees ?? "",
          terms: fields.terms ?? "",
          repeat: "",
          order: orderBoundOf(tablePage("4 guests", "8:00 PM")),
        },
      },
    }));
    const asked = gate({ session_id: id, ref: "confirm", commit: fields });
    expect(await asked.answer).toBe("user-approval");
    expect(world.guardAsked).toBe(0);
    expect(
      actPrompt({
        input: { session_id: id, action: "click", commit: fields },
        callId: asked.callId,
      })
    ).toContain(
      "You asked for 2 people at 7 pm, and this is for 4 people at 8 pm."
    );
    expect(runOf(id).goalNotes?.[asked.callId]).toBeDefined();
  });
});
