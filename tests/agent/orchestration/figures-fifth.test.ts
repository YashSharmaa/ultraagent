/**
 * The fifth check on the figures door (sb-fix-3) through the agent's readings: a research claim's
 * figures are held by the every-token rule their own records use. A figure in no source's form,
 * unclassed ones included, asks the claim whole; money stated only by their request, by a working
 * of ours, or past a word the reader did not read is read as what the claim says it is; only every
 * clear yes says it plainly. The model and the screen are stood in for at their ports. Made-up
 * pages.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import type { DecideRequest, DecideResult } from "@core/ports/llm";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";

interface State {
  asked: DecideRequest[];
  /** The chance of yes by question id; unset is no answer. */
  chances: Record<string, number>;
  held: ReadonlySet<string>;
  fails: boolean;
  /** Every text handed to the screen, whole, and the most screened at once. */
  screened: string[];
  inFlight: number;
  most: number;
}
const state = vi.hoisted((): State => ({
  asked: [],
  chances: {},
  held: new Set(),
  fails: false,
  screened: [],
  inFlight: 0,
  most: 0,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      contentScreen: {},
      llm: {
        decide: async (request: DecideRequest): Promise<DecideResult> => {
          state.asked.push(request);
          if (state.fails) throw new Error("down");
          return {
            answers: request.questions.flatMap(({ id }) => {
              const chance = state.chances[id];
              return chance === undefined
                ? []
                : [{ id, value: chance >= 0.5, probability: chance }];
            }),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            answeredBy: "typesafe",
          };
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/messaging/screen", async () =>
  (await import("@tests/helpers/background-screen")).backgroundScreen({
    held: (text) => [...state.held].some((words) => text.includes(words)),
    seen: async (text) => {
      state.screened.push(text);
      state.inFlight += 1;
      state.most = Math.max(state.most, state.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      state.inFlight -= 1;
    },
  })
);
vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: async () => seedPrompts,
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));

const { figuresReadAsClaimed } =
  await import("@agent/lib/orchestration/figure-readings");
const { workOutPrefix } = await import("@core/orchestration/fan-in");

const job = {
  taskId: "00000000-0000-4000-8000-000000000003",
  market: "au",
  channel: "telegram",
  subjectHash: "h",
  traceId: "t",
  request: "What would Pro cost a year for our 25 users?",
};
const pricing: EvidenceItem = {
  id: "p1",
  kind: "page",
  source: "web_fetch",
  url: "https://pro.example/",
  text: "Pro plan: A$12.50 per user per month. Setup ₹10 hazaar.",
};
const news: EvidenceItem = {
  id: "p2",
  kind: "page",
  source: "web_fetch",
  url: "https://news.example/",
  text: "Acme raised A$3,000 in its seed round.",
};
const working: EvidenceItem = {
  id: "w1",
  kind: "execution",
  source: "work_out",
  text: `${workOutPrefix}${JSON.stringify({
    operation: "product",
    inputs: [
      {
        is: "price per user each month",
        value: "A$12.50",
        per: "month",
        from: "p1",
      },
      { is: "their users", value: "25", from: "request" },
    ],
    worked: "A$12.50 a month × 25 × 12 = A$3,750 a year",
    result: {
      value: "A$3,750",
      is: "the yearly cost for their team",
      per: "year",
    },
    exact: { kind: "money", fraction: "3750/1", units: [] },
  })}`,
};
const claim = (
  text: string,
  evidence: readonly string[] = ["p1"]
): WorkerClaim => ({ text, evidence: [...evidence] });
const research = (
  claims: readonly WorkerClaim[],
  evidence: readonly EvidenceItem[] = [pricing],
  request = job.request
) => figuresReadAsClaimed({ ...job, request }, claims, evidence, "research");
const ids = () =>
  state.asked.flatMap((call) => call.questions.map(({ id }) => id));

beforeEach(() => {
  state.screened = [];
  state.inFlight = 0;
  state.most = 0;
  state.asked = [];
  state.chances = {};
  state.held = new Set();
  state.fails = false;
});

describe("a research claim's figures, by the every-token rule (the fifth check's highs)", () => {
  it("says a claim plainly at once where a read it cites states every figure, asking nothing", async () => {
    const said = claim("Pro costs A$12.50 per user per month.");
    expect(await research([said])).toEqual(new Set([said]));
    expect(state.asked).toEqual([]);
  });

  it.each([
    "For your 25 users Pro comes to AUD 3.570 a year.",
    "For your 25 users Pro comes to A$3 570 a year.",
    "For your 25 users Pro comes to about three thousand five hundred dollars a year.",
    "Pro comes to €3.570,00 a year for 25 users.",
    "Pro for 25 users costs between A$3,600 and A$3,900 a year.",
    "Pro for 25 users is 300 seat-months of billing a year.",
  ])(
    "asks the claim whole where a figure is in no source's form, and says it plainly only on a yes: %s",
    async (text) => {
      const said = claim(text);
      expect(await research([said])).toEqual(new Set());
      expect(ids()).toContain("claim_stated_1");
      state.asked = [];
      // "25 users" is stated by their request alone, so it is read as what the claim says it is
      // too (sc-fix): a count as well as money.
      state.chances = { claim_stated_1: 0.95, working_holds_1: 0.95 };
      expect(await research([said])).toEqual(new Set([said]));
    }
  );

  it("counts no figure an uncited read happens to write", async () => {
    const said = claim("For your 25 users Pro comes to A$3,000 for the year.");
    expect(await research([said], [pricing, news])).toEqual(new Set());
    // Their own "25 users" is asked as a count stated only by their request (sc-fix).
    expect(ids()).toEqual(["working_holds_1", "claim_stated_1"]);
  });

  it("reads money stated only by their request as what the claim says it is", async () => {
    const said = claim(
      "Pro for 25 users comes to A$3,000, within your budget."
    );
    const request =
      "My budget is A$3,000. What would Pro cost a year for our 25 users?";
    expect(await research([said], [pricing], request)).toEqual(new Set());
    // The count of their users and their budget, each stated only by their request (sc-fix).
    expect(ids()).toEqual(["working_holds_1", "working_holds_2"]);
    state.asked = [];
    state.chances = { working_holds_1: 0.95 };
    expect(await research([said], [pricing], request)).toEqual(new Set());
    state.asked = [];
    state.chances = { working_holds_1: 0.95, working_holds_2: 0.95 };
    expect(await research([said], [pricing], request)).toEqual(new Set([said]));
  });

  it("reads a working's result said with its period, with its labels, never on the judge alone", async () => {
    const said = claim("For your 25 users Pro comes to A$3,750 a year.", [
      "p1",
      "w1",
    ]);
    expect(await research([said], [pricing, working])).toEqual(new Set());
    // Their "25 users" first, as a count stated only by their request (sc-fix), then the result.
    expect(ids()).toEqual(["working_holds_1", "working_holds_2"]);
    const shown = JSON.stringify(state.asked[0]?.input);
    expect(shown).toContain("the yearly cost for their team");
    state.asked = [];
    state.chances = { working_holds_1: 0.95, working_holds_2: 0.95 };
    expect(await research([said], [pricing, working])).toEqual(new Set([said]));
  });

  it("asks of a figure stated only past a word after it the reader did not read", async () => {
    const said = claim("Setup is ₹10.");
    expect(await research([said])).toEqual(new Set());
    expect(ids()).toEqual(["working_holds_1"]);
    expect(JSON.stringify(state.asked[0]?.input)).toContain("hazaar");
  });

  it("asks of a count a read states for another thing, and of one only their request states (sc-fix)", async () => {
    const course: EvidenceItem = {
      id: "c1",
      kind: "page",
      source: "web_fetch",
      url: "https://course.example/",
      text: "Course length: 12 months. Hotel Lumiere is 5 km from the station.",
    };
    const weeks = claim("The course runs for 12 weeks.", ["c1"]);
    const minutes = claim("Hotel Lumiere is 5 minutes from the station.", [
      "c1",
    ]);
    expect(await research([weeks, minutes], [course])).toEqual(new Set());
    expect(ids()).toEqual(["working_holds_1", "working_holds_2"]);
    state.asked = [];
    const warranty = claim("The Bosch drill's warranty lasts 3 years.", ["c1"]);
    expect(
      await research([warranty], [course], "Which drill has a 3 year warranty?")
    ).toEqual(new Set());
    expect(ids()).toEqual(["working_holds_1"]);
  });

  it("asks a claim with no token the reader finds whole (sc-fix)", async () => {
    const said = claim("Der Pro-Plan kostet dreihundert Euro im Monat.");
    expect(await research([said])).toEqual(new Set());
    expect(ids()).toEqual(["claim_stated_1"]);
    state.asked = [];
    state.chances = { claim_stated_1: 0.95 };
    expect(await research([said])).toEqual(new Set([said]));
  });

  it("reads a figure in another script's digits as its digits (sc-fix)", async () => {
    const said = claim("Pro costs A$१२.५० per user per month.");
    expect(await research([said])).toEqual(new Set([said]));
    const wrong = claim("Pro costs A$४९.५० per user per month.");
    expect(await research([wrong])).toEqual(new Set());
    expect(ids()).toEqual(["claim_stated_1"]);
  });

  it("leaves the judge's verdict standing where the reading timed out or failed, which is no doubt (SAF45)", async () => {
    const said = claim("For your 25 users Pro comes to AUD 3.570 a year.");
    state.chances = {};
    state.fails = true;
    expect(await research([said])).toEqual(new Set([said]));
    // A clear no still marks it, and a question answered with no clear yes is no pass.
    state.fails = false;
    state.chances = { claim_stated_1: 0.05 };
    expect(await research([said])).toEqual(new Set());
    state.chances = {};
    expect(await research([said])).toEqual(new Set());
  });

  it("says nothing plainly where the screen holds its words, whatever the reading does", async () => {
    const said = claim("For your 25 users Pro comes to AUD 3.570 a year.");
    state.chances = { claim_stated_1: 0.95 };
    state.held = new Set(["AUD 3.570"]);
    expect(await research([said])).toEqual(new Set());
    state.fails = true;
    expect(await research([said])).toEqual(new Set());
  });
});
