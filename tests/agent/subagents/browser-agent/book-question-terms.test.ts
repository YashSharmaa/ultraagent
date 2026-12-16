/**
 * What a booking's details question names, and what its yes then covers (the founders' answer F5,
 * decision C3F5; findings 73 and 99), through the worker's real gates on a fake browser port and a
 * fake decision model, at $0. Made-up sites and people.
 *
 * - 73: share_details' question that also covers the final press named the site, the details, the
 *   total and the slot, but not the fees or the change and cancel terms the page shows, and the
 *   final press then went on that yes with no fee or terms compared. It now names both, and a
 *   page whose fees or terms changed since asks again; one that did not change asks nothing more.
 * - 99: a trial's "$0.00 today, then $499.00/year" was named nowhere and held by no circle cap.
 *   Both questions now name the later charge, and the cap is measured on it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as EveContext from "eve/context";
import type * as Screen from "@agent/lib/messaging/screen";
import type { ElementTarget } from "@core/ports/browser";
import type { AccessScope } from "@shared/identity/access-scope";
import type { ActRequest } from "@agent/subagents/browser-agent/lib/commit";
import { capAmountOf } from "@core/browser/commit";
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
  /** The page the browser is on, as the port reads it, and the final button there. */
  page: { url: string; text: string };
  /** Each press the circle's cap was asked about, and what it answers. */
  capAsked: { total: string; repeat?: string | undefined }[];
  capSays: string | undefined;
}
const world = vi.hoisted((): World => ({
  page: { url: "", text: "" },
  capAsked: [],
  capSays: undefined,
}));

const button = (name: string): ElementTarget => ({
  role: "button",
  name,
  origin: new URL(world.page.url).origin,
  enabled: true,
  pageText: world.page.text,
});

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: {
          observe: () =>
            Promise.resolve({
              url: world.page.url,
              title: "",
              text: world.page.text.replace(/\s+/gu, " "),
              lines: world.page.text,
              elements: [],
              fingerprint: "0",
              signals: {
                captcha: false,
                twoFactor: false,
                login: false,
                blocked: false,
                legalNotice: false,
                canvas: false,
              },
            }),
          target: (_id: string, at: { readonly ref: string }) =>
            Promise.resolve(
              at.ref === "confirm" ? button("Confirm booking") : null
            ),
          hold: () => Promise.resolve(),
        },
        authorize: () => Promise.resolve({ outcome: "deny" }),
        llm: {
          decide: (request: {
            readonly questions: readonly { readonly id: string }[];
          }) => {
            const [question] = request.questions;
            return Promise.resolve({
              answers:
                question?.id === "press_matches_ask"
                  ? [
                      {
                        id: "press_matches_ask",
                        value: true,
                        probability: 0.97,
                      },
                    ]
                  : [],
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
    Promise.resolve({ sessionId, createdAt: "2026-11-19T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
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
  secondYesForPress: (input: { total: string; repeat?: string }) => {
    world.capAsked.push({ total: input.total, repeat: input.repeat });
    return Promise.resolve(world.capSays);
  },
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
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<typeof Screen>()),
  screenedRead: () => Promise.resolve(),
}));
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<object>()),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({
      request: "Book a table for two at 7pm on Friday at Harbour Kitchen",
      assignment: "Book it.",
    }),
  evidenceOfTask: () => Promise.resolve([]),
}));

const { actPrompt, listGate } =
  await import("@agent/subagents/browser-agent/lib/commit");
const { runOf, startRun } =
  await import("@agent/subagents/browser-agent/lib/session");
const { default: shareDetails } =
  await import("@agent/subagents/browser-agent/tools/share_details");

// SAFETY: the gates read `current.principalId` of the auth, and nothing else of it here.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The field the press gate reads.
const auth = {
  current: { principalId: "better-auth:user-1" },
  initiator: null,
} as never;
let calls = 0;
const nextCall = () => `call-${String((calls += 1))}`;
const contextOf = (callId: string) =>
  toolContextFor({ parentSessionId: "root-1", callId, auth });

function gate(input: ActRequest) {
  const callId = nextCall();
  return {
    callId,
    answer: listGate({
      ...contextOf(callId),
      abortSignal: new AbortController().signal,
      toolName: "browser_act",
      toolInput: { action: "click", ...input },
    }),
  };
}

const fieldsSchema = z.looseObject({
  site: z.string(),
  button: z.string(),
  total: z.string(),
  check: z.string(),
});

/** The commit fields the final press was sent back with. */
async function fieldsOf(id: string) {
  const sent = await gate({ session_id: id, ref: "confirm" }).answer;
  const reason = z.object({ reason: z.string() }).parse(sent).reason;
  const fields = /commit: (\{.*\}), copied exactly/u.exec(reason)?.[1];
  if (fields === undefined) throw new Error(`no fields in: ${reason}`);
  return fieldsSchema.parse(JSON.parse(fields));
}

const approval = z
  .looseObject({
    request: z.custom<(context: never) => Promise<string | object>>(
      (value) => value instanceof Function
    ),
    prompt: z.custom<(call: never) => string>(
      (value) => value instanceof Function
    ),
  })
  .parse(shareDetails.approval);

/** share_details asked, as eve asks it, and then said yes to. */
async function sharedAndCovered(id: string, total: string) {
  const callId = nextCall();
  const input = {
    session_id: id,
    site: new URL(world.page.url).host,
    details: ["name", "email"] as const,
    book_total: total,
  };
  // SAFETY: the details gate reads `session`, `toolInput` and `callId`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
  const answer = await approval.request({
    ...contextOf(callId),
    toolInput: input,
    callId,
  } as never);
  // SAFETY: the prompt reads `input` and `callId`, and nothing else of the call.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a prompt reads.
  const question = approval.prompt({ input, callId } as never);
  await shareDetails.execute(
    { ...input, details: ["name", "email"] },
    contextOf(callId)
  );
  return { answer, question };
}

const tablePage = (fee: string) =>
  [
    "Your table at Harbour Kitchen",
    "Fri 20 Nov · 7:00 PM",
    "2 guests",
    `Booking fee A$${fee}`,
    "Free cancellation until 24 hours before",
    "Total A$300.00",
    "Confirm booking",
  ].join("\n");

const trialPage = [
  "Start your Pro trial",
  "Pro plan",
  "$0.00 today, then $499.00/year",
  "Total due today $0.00",
  "Confirm booking",
].join("\n");

beforeEach(() => {
  world.capAsked = [];
  world.capSays = undefined;
});

describe("a details question that covers the final press names the fees and terms (F5, 73)", () => {
  it("names the page's fees and its change and cancel terms in the question", async () => {
    const id = "fees-1";
    world.page = {
      url: "https://tables.example/book",
      text: tablePage("5.00"),
    };
    startRun(id, "tables.example");
    const { answer, question } = await sharedAndCovered(id, "A$300.00");
    expect(answer).toBe("user-approval");
    expect(question).toContain("It also shows these fees: booking fee A$5.00.");
    expect(question).toContain(
      "Its change and cancel terms: Free cancellation until 24 hours before."
    );
    expect(question).toContain(
      "only if the total, fees and terms are still these."
    );
  });

  it("asks nothing more at the final press when nothing changed", async () => {
    const id = "fees-2";
    world.page = {
      url: "https://tables.example/book",
      text: tablePage("5.00"),
    };
    startRun(id, "tables.example");
    await sharedAndCovered(id, "A$300.00");
    const fields = await fieldsOf(id);
    expect(
      await gate({ session_id: id, ref: "confirm", commit: fields }).answer
    ).toBe("not-applicable");
  });

  it("asks again at the final press when the fee changed after the yes", async () => {
    const id = "fees-3";
    world.page = {
      url: "https://tables.example/book",
      text: tablePage("5.00"),
    };
    startRun(id, "tables.example");
    await sharedAndCovered(id, "A$300.00");
    world.page = {
      url: "https://tables.example/book",
      text: tablePage("9.00"),
    };
    const fields = await fieldsOf(id);
    expect(
      await gate({ session_id: id, ref: "confirm", commit: fields }).answer
    ).toBe("user-approval");
    expect(runOf(id).bookAt).toBeDefined();
  });

  // C3V22 (cold verifier c3): the terms and a later charge are bound as the fees are, each alone.
  it("asks again at the final press when only the terms changed after the yes", async () => {
    const id = "fees-4";
    world.page = {
      url: "https://tables.example/book",
      text: tablePage("5.00"),
    };
    startRun(id, "tables.example");
    await sharedAndCovered(id, "A$300.00");
    world.page = {
      url: "https://tables.example/book",
      text: tablePage("5.00").replace(
        "Free cancellation until 24 hours before",
        "Non-refundable"
      ),
    };
    const fields = await fieldsOf(id);
    expect(
      await gate({ session_id: id, ref: "confirm", commit: fields }).answer
    ).toBe("user-approval");
  });

  it("asks again at the final press when only the later charge changed after the yes", async () => {
    const id = "trial-3";
    world.page = { url: "https://plans.example/checkout", text: trialPage };
    startRun(id, "plans.example");
    await sharedAndCovered(id, "$0.00");
    world.page = {
      url: "https://plans.example/checkout",
      text: trialPage.replace("$499.00/year", "$799.00/year"),
    };
    const fields = await fieldsOf(id);
    expect(
      await gate({ session_id: id, ref: "confirm", commit: fields }).answer
    ).toBe("user-approval");
  });
});

describe("a trial's later charge in the question and under the cap (F5, 99)", () => {
  it("names the later charge in the details question and in the press's question", async () => {
    const id = "trial-1";
    world.page = { url: "https://plans.example/checkout", text: trialPage };
    startRun(id, "plans.example");
    const { question } = await sharedAndCovered(id, "$0.00");
    expect(question).toContain(
      "The page shows $0.00 today, then $499.00/year."
    );
    const fields = await fieldsOf(id);
    expect(
      actPrompt({
        input: { session_id: id, action: "click", commit: fields },
      })
    ).toContain("The page shows $0.00 today, then $499.00/year.");
  });

  it("gives the circle's cap the later charge, and the press waits when the cap holds it", async () => {
    const id = "trial-2";
    world.page = { url: "https://plans.example/checkout", text: trialPage };
    startRun(id, "plans.example");
    const fields = await fieldsOf(id);
    world.capSays =
      "This is over the $300.00 they and Sam agreed, so it waits for Sam's tap. Nothing was pressed: stop here and hand back.";
    const answer = await gate({
      session_id: id,
      ref: "confirm",
      commit: fields,
    }).answer;
    expect(world.capAsked).toEqual([
      { total: "$0.00", repeat: "$0.00 today, then $499.00/year" },
    ]);
    expect(answer).toMatchObject({ type: "denied" });
  });

  it("measures the cap on the later charge when nothing is due now", () => {
    expect(
      capAmountOf("$0.00", "$0.00 today, then $499.00/year", "USD")
    ).toEqual({ minor: 49_900, currency: "USD" });
    expect(capAmountOf("$20.00", "then $499.00/year", "USD")).toEqual({
      minor: 2000,
      currency: "USD",
    });
    // Another currency than the total's is not the cap's.
    expect(capAmountOf("$0.00", "then €499.00/year", "USD")).toBeUndefined();
  });
});
