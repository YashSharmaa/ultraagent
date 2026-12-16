/**
 * A total a reply states beside its parts is said as their sum (RPL6): the replay of 3 December's
 * S12 said "₹74,97,600" for year lines that come to ₹75,00,600, in a reply written straight from
 * the lease it read, which no figure check reached. Code finds it, the decision layer reads it as
 * their total, and only then is it corrected; no yes, or no answer, leaves the reply as written.
 * Made-up figures; the decision layer is scripted.
 */
import { describe, expect, it, vi } from "vitest";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import type { DecideRequest } from "@core/ports/llm";

/** What the scripted decision layer answers, and the questions it was asked. */
interface Scripted {
  chance: number | undefined;
  asked: string[];
}

const state = vi.hoisted((): Scripted => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
  return { chance: 0.95, asked: [] };
});
vi.mock("@compose/production", () => ({
  productionComposition: {
    prompts: {
      forTurn: () => Promise.resolve(seedSnapshot(promptSeeds).view()),
    },
    stackFor: () => ({
      llm: {
        decide: (request: DecideRequest) => {
          state.asked.push(...request.questions.map(({ id }) => id));
          if (state.chance === undefined) {
            return Promise.reject(new Error("late"));
          }
          return Promise.resolve({
            answers: request.questions.map(({ id }) => ({
              id,
              value: true,
              probability: state.chance,
            })),
          });
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { withTotalsReadded } = await import("@agent/lib/messaging/outbound");

const turn = {
  turnKey: "turn-totals",
  market: "in",
  channel: "telegram",
  subjectHash: "subject",
} as const;
const reply =
  "Rent alone over the 36-month lock-in: ₹62,47,500, before GST. That's ₹18,00,000 in year one, ₹20,70,000 in year two and ₹23,80,500 in year three.";

describe("a total said beside its parts (RPL6)", () => {
  it("is said as their sum once the decision layer reads it as their total", async () => {
    state.chance = 0.95;
    state.asked.length = 0;
    const said = await withTotalsReadded(turn, reply);
    expect(said).toContain("₹62,50,500, before GST");
    expect(said).not.toContain("₹62,47,500");
    expect(state.asked).toHaveLength(1);
  });

  it("stays as written where the decision layer reads no total, or gives no answer", async () => {
    state.chance = 0.3;
    expect(await withTotalsReadded(turn, reply)).toBe(reply);
    state.chance = undefined;
    expect(await withTotalsReadded(turn, reply)).toBe(reply);
  });

  // The cold check's S12: "₹75,06,600, ₹21,60,000 in year 1, ..." reached the person, as the style
  // guard says a dash: written with one, the parts read as amounts less, and nothing was asked.
  it("reads a dash between a total and its parts as it is said, a comma", async () => {
    state.chance = 0.95;
    for (const dash of [" — ", " – ", "—"]) {
      state.asked.length = 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time: each counts its own asks.
      const said = await withTotalsReadded(
        turn,
        `Rent alone over the lock-in: ₹62,47,500${dash}₹18,00,000 in year one, ₹20,70,000 in year two and ₹23,80,500 in year three.`
      );
      expect(said).toContain("₹62,50,500");
      expect(said).not.toContain("₹62,47,500");
      expect(state.asked).toHaveLength(1);
    }
    // A range keeps its hyphen, as the style guard writes it, and asks nothing.
    state.asked.length = 0;
    const range = "Desks cost ₹8,000–₹9,500 a month.";
    expect(await withTotalsReadded(turn, range)).toBe(range);
    expect(state.asked).toEqual([]);
  });

  it("asks nothing where every total its parts come to is said right", async () => {
    state.asked.length = 0;
    const right = reply.replace("₹62,47,500", "₹62,50,500");
    expect(await withTotalsReadded(turn, right)).toBe(right);
    expect(state.asked).toEqual([]);
  });
});
