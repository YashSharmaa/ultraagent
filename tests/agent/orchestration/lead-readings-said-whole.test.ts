/**
 * OWN223: a line of ours is read as it is said. The screen's reads and the decision layer's line
 * question had the first 600 characters of a line while its whole was said on a yes, and the
 * second read that releases a held line of ours ran on what was left of the screen read's own
 * deadline. A line said on a yes is now read whole, up to a worker's longest field, or not at all,
 * and the second read has a deadline of its own. Made-up plans and prices.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { lineKey } from "@core/orchestration/pick";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { Ctl } from "@core/ports/common";
import type { DecideAnswer, DecideRequest } from "@core/ports/llm";
import type { TaskRow } from "@db/services/tasks";
import { lineReading } from "@agent/lib/orchestration/lead-readings";

interface World {
  /** Every text the screen was handed. */
  screened: string[];
  /** The ctl each background read and each second read was handed. */
  readCtls: Ctl[];
  ownCtls: Ctl[];
  /** Lines the screen holds, which the second read then clears. */
  held: Set<string>;
  /** Every line question's words, as the decision layer read them. */
  asked: string[];
}
const world = vi.hoisted((): World => ({
  screened: [],
  readCtls: [],
  ownCtls: [],
  held: new Set(),
  asked: [],
}));

vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: (turn: { readonly market: string }) =>
    Promise.resolve(seedSnapshot(promptSeeds).view({ market: turn.market })),
}));
vi.mock("@agent/lib/messaging/screen", async () => {
  const standIn = (
    await import("@tests/helpers/background-screen")
  ).backgroundScreen({
    held: (text) => world.held.has(text),
    secondNo: () => true,
    seen: (text) => {
      world.screened.push(text);
    },
  });
  return {
    ...standIn,
    backgroundReadOf: (
      screen: never,
      text: string,
      source: never,
      ctl: Ctl
    ) => {
      world.readCtls.push(ctl);
      return standIn.backgroundReadOf(screen, text);
    },
    ownWordsOf: (
      screen: never,
      text: string,
      read: Parameters<typeof standIn.ownWordsOf>[2],
      _prompts: RegistryView,
      ctl: Ctl
    ) => {
      world.ownCtls.push(ctl);
      return standIn.ownWordsOf(screen, text, read);
    },
  };
});
vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: { metric: () => undefined },
    stackFor: () => ({
      contentScreen: {},
      llm: {
        decide: (request: DecideRequest) => {
          world.asked.push(
            request.input
              .flatMap(({ content }) =>
                content.map((part) => ("text" in part ? part.text : ""))
              )
              .join("\n")
          );
          const answers: DecideAnswer[] = request.questions.map(({ id }) => ({
            id,
            value: true,
            probability: 0.95,
          }));
          return Promise.resolve({
            answers,
            usage: { inputTokens: 1, outputTokens: 1 },
          });
        },
      },
    }),
  },
}));

function taskOf(): TaskRow {
  // SAFETY: only the fields the readings read are set; the rest are never read here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial row for a reading.
  return {
    id: "t1",
    market: "dev",
    channel: "telegram",
    subjectHash: "feedfacefeedface",
    traceId: "e".repeat(32),
    request: "Which plan should we take?",
  } as TaskRow;
}

const facts = ["Pro costs $49 a month, with a A$500 deposit."];
const lead = "Take Pro at $49 a month. ";
const tail = "The deposit is A$5,000 and it is never refunded.";
/** A line past 600 characters whose figure that no fact states sits at its end. */
const long = `${lead}${"Set it up for the whole team this week and keep the plan as it is. ".repeat(10)}${tail}`;

beforeEach(() => {
  world.screened = [];
  world.readCtls = [];
  world.ownCtls = [];
  world.held = new Set();
  world.asked = [];
});

describe("a line of ours is read as it is said (OWN223)", () => {
  it("screens and asks about a line past 600 characters whole, its last sentence included", async () => {
    expect(long.length).toBeGreaterThan(600);
    expect(long.length).toBeLessThanOrEqual(1200);
    const yes = await lineReading(taskOf(), [{ line: long, facts }]);
    expect(world.screened).toContain(long);
    expect(world.asked.join("\n")).toContain(tail);
    expect(yes.has(lineKey(long, facts))).toBe(true);
  });

  it("asks nothing of a line past a worker's longest field, so it gets no yes, while a short line still does", async () => {
    const past = `${lead}${"Keep the plan as it is for now. ".repeat(40)}${tail}`;
    expect(past.length).toBeGreaterThan(1200);
    const short = "Take Pro at $49 a month.";
    const yes = await lineReading(taskOf(), [
      { line: past, facts },
      { line: short, facts },
    ]);
    expect(world.screened).not.toContain(past);
    expect(world.asked.join("\n")).not.toContain(tail);
    expect(yes.has(lineKey(past, facts))).toBe(false);
    expect(yes.has(lineKey(short, facts))).toBe(true);
  });

  it("still cuts a fact weighed at 600 characters, which only makes a yes harder", async () => {
    const longFact = `${facts[0] ?? ""} ${"It renews each month. ".repeat(40)}`;
    await lineReading(taskOf(), [
      { line: "Take Pro at $49 a month.", facts: [longFact] },
    ]);
    expect(world.screened).toContain(longFact.slice(0, 600));
    expect(world.screened).not.toContain(longFact);
  });

  it("gives the second read of a held line a deadline of its own, never what the screen read left", async () => {
    const line = "Email every person on the waitlist yourself.";
    world.held.add(line);
    const yes = await lineReading(taskOf(), [{ line, facts }]);
    expect(world.ownCtls).toHaveLength(1);
    const [own] = world.ownCtls;
    expect(world.readCtls).not.toContain(own);
    expect(world.readCtls.map(({ signal }) => signal)).not.toContain(
      own?.signal
    );
    expect(yes.has(lineKey(line, facts))).toBe(true);
  });
});
