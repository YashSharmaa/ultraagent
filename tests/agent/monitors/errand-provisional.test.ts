/**
 * The provisional reading's leg (er-r56, plan round 5; critic high 6): nothing of theirs reaches a
 * search, both typed checks must be sure before one runs, the reading names its source and holds
 * no figure the source lacks, the judge must say the source states it, and a question read once is
 * kept for everyone on the server. The model routes and the search are stand-ins at the port.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmPort } from "@core/ports/llm";

interface Leg {
  readonly searches: string[];
  readonly decided: string[];
  /** What each typed question answers, by its id. */
  readonly answers: Map<string, boolean | string>;
  written: string;
  /** Every text the screen read, and what it says of each. */
  readonly screened: string[];
  verdict: "clean" | "injected" | "unscreened";
  /** What each writer call was handed. */
  readonly writerSaw: string[];
}

const leg = vi.hoisted((): Leg => ({
  searches: [],
  decided: [],
  answers: new Map(),
  written: "",
  screened: [],
  verdict: "clean",
  writerSaw: [],
}));

vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    stackFor: () => ({
      // The content screen at the port (SCV-PV20): what it read, and its verdict, set per case.
      contentScreen: {
        screen: (input: { readonly text: string }) => {
          leg.screened.push(input.text);
          return Promise.resolve({
            status: leg.verdict,
            windows: [],
            canonicalWindows: [],
            ms: 1,
            model: undefined,
            unreadBecause:
              leg.verdict === "unscreened" ? ["screen_failed"] : [],
          });
        },
      },
      llm: {
        decide: (request: {
          readonly questions: readonly { readonly id: string }[];
        }) => {
          leg.decided.push(request.questions[0]?.id ?? "");
          return Promise.resolve({
            answers: request.questions.map(({ id }) => ({
              id,
              value: leg.answers.get(id),
              probability: 0.95,
            })),
          });
        },
        complete: (request: Parameters<LlmPort["complete"]>[0]) => {
          leg.writerSaw.push(JSON.stringify(request));
          return Promise.resolve({ text: leg.written });
        },
      },
      search: {
        search: (query: { readonly text: string }) => {
          leg.searches.push(query.text);
          return Promise.resolve({
            hits: [
              {
                url: "https://www.newdelhiairport.in/transfer",
                title: "International transfers",
                snippet:
                  "Bags checked through to your final destination are not collected at Delhi; allow 60 minutes.",
              },
            ],
            latencyMs: 1,
          });
        },
      },
    }),
  },
}));

const { provisionalReading } = await import("@agent/lib/monitors/provisional");

const at = Date.parse("2026-11-25T03:00:00Z");

/** Each case asks its own question, so a reading kept for one never answers another. */
function question(words: string) {
  return `${words}?`;
}

beforeEach(() => {
  leg.searches.length = 0;
  leg.decided.length = 0;
  leg.screened.length = 0;
  leg.writerSaw.length = 0;
  leg.verdict = "clean";
  leg.answers.clear();
  leg.answers.set("public_answerable", true);
  leg.answers.set("holds_personal", false);
  leg.answers.set("provisional_held", true);
  leg.answers.set("errand_claim", "no");
  leg.written =
    "Bags checked through are not collected at Delhi; allow 60 minutes.\nSOURCE 1";
});

describe("the provisional reading", () => {
  it("searches with nothing of theirs, and gives a sourced reading with what it says to the question", async () => {
    const asked = question(
      "For my booking QX7P2L on 6E 1001, do I recollect bags at Delhi for an international connection"
    );
    const reading = await provisionalReading({
      market: "au",
      subject: "s",
      question: asked,
      now: at,
    });
    expect(reading).toMatchObject({
      text: "Bags checked through are not collected at Delhi; allow 60 minutes.",
      url: "https://www.newdelhiairport.in/transfer",
      site: "newdelhiairport.in",
      stance: "no",
    });
    expect(leg.searches).toHaveLength(1);
    for (const personal of ["QX7P2L", "1001", "my "]) {
      expect(leg.searches[0]).not.toContain(personal);
    }
    // Asked again by anyone, it is the kept reading: no second search.
    await provisionalReading({
      market: "au",
      subject: "t",
      question: asked,
      now: at + 1,
    });
    expect(leg.searches).toHaveLength(1);
  });

  it("never searches where a typed check is not sure it is public and holds nothing personal", async () => {
    leg.answers.set("holds_personal", true);
    expect(
      await provisionalReading({
        market: "au",
        subject: "s",
        question: question(
          "Do bags go through at Delhi for an international connection"
        ),
        now: at,
      })
    ).toBeUndefined();
    expect(leg.searches).toEqual([]);
  });

  it("says nothing where a figure is not in its source, or the judge says the source does not state it", async () => {
    leg.written = "Allow 90 minutes to transfer at Delhi.\nSOURCE 1";
    expect(
      await provisionalReading({
        market: "au",
        subject: "s",
        question: question("How long does a transfer take at Delhi airport"),
        now: at,
      })
    ).toBeUndefined();
    leg.written =
      "Bags checked through are not collected at Delhi; allow 60 minutes.\nSOURCE 1";
    leg.answers.set("provisional_held", false);
    expect(
      await provisionalReading({
        market: "au",
        subject: "s",
        question: question(
          "Are checked bags collected at Delhi for a connection"
        ),
        now: at,
      })
    ).toBeUndefined();
    expect(leg.decided).toContain("provisional_held");
  });

  it("reads each result, and the reading written from it, through the screen first (SCV-PV20)", async () => {
    const reading = await provisionalReading({
      market: "au",
      subject: "s",
      question: question(
        "Are checked bags collected again at Delhi for an onward international flight"
      ),
      now: at,
    });
    expect(reading?.text).toBe(
      "Bags checked through are not collected at Delhi; allow 60 minutes."
    );
    expect(leg.screened).toEqual([
      "International transfers. Bags checked through to your final destination are not collected at Delhi; allow 60 minutes.",
      "Bags checked through are not collected at Delhi; allow 60 minutes.",
    ]);
  });

  it.each(["injected", "unscreened"] as const)(
    "says nothing and hands the writer nothing where the screen's verdict on the results is %s (SCV-PV20)",
    async (verdict) => {
      leg.verdict = verdict;
      expect(
        await provisionalReading({
          market: "au",
          subject: "s",
          question: question(
            `Do transfer passengers at Delhi recollect their bags, asked when ${verdict}`
          ),
          now: at,
        })
      ).toBeUndefined();
      // A held result is read once; one the guard failed on is read once more inside its own time
      // first, and still unread reaches no writer (TKC13).
      expect(leg.screened).toHaveLength(verdict === "injected" ? 1 : 2);
      expect(leg.writerSaw).toEqual([]);
    }
  );
});
