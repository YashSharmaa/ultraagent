/**
 * W28 (ruling K9): their own "take it to the step before payment" is the yes for the cart and the
 * form steps only where the code floor finds a payment-step phrase in this job's request and the
 * decision model reads it as that ask, both. The press picks the option from this job's own card,
 * and every later press is held to that pick. A no from either, a failed call, or a press no
 * option of the card covers, and it is asked as before. Made-up store and prices.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as EveContext from "eve/context";
import type { EvidenceItem } from "@core/orchestration/report";
import type { ElementTarget } from "@core/ports/browser";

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
  request: string;
  evidence: EvidenceItem[];
  kept: {
    readonly id?: string;
    readonly source: string;
    readonly text: string;
  }[];
  asked: number;
}
const world = vi.hoisted((): World => ({
  request: "",
  evidence: [],
  kept: [],
  asked: 0,
}));

vi.mock("@db/services/tasks", () => ({
  readTask: () => Promise.resolve({ request: world.request }),
  evidenceOfTask: () => Promise.resolve([...world.evidence]),
  saveEvidence: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: { readonly callId?: string },
    item: {
      readonly id?: string;
      readonly source: string;
      readonly text: string;
    }
  ) => {
    world.kept.push(item);
    return Promise.resolve(item.id);
  },
}));
vi.mock("@agent/lib/messaging/screen", () => ({
  sessionScreenHolds: () => Promise.resolve({ askBeforeCommit: false }),
}));

const { notePassReached, passCoversPress } = await import("../offer-pass");
const { followUpLine } = await import("@core/browser/offer-pass");
const { startRun, runOf } = await import("../session");
const { toolContextFor } = await import("@tests/helpers/tool-context");

const auth = {
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user" as const,
    attributes: {
      taskId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab",
      rootId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab",
      attempt: "1",
      market: "in",
      channel: "telegram",
      subjectHash: "h",
      traceId: "0".repeat(32),
      grantedTools: "run_browser,finish_task",
      kind: "browser",
    },
  },
  initiator: null,
};
const context = toolContextFor({ auth });

/** The decision model, answering the direct-ask question with this chance of yes. */
const decides = (chance: number | "fails") => ({
  llm: {
    decide: () => {
      world.asked += 1;
      return chance === "fails"
        ? Promise.reject(new Error("down"))
        : Promise.resolve({
            answers: [
              {
                id: "asked_step_before_payment",
                value: chance >= 0.5,
                probability: chance,
              },
            ],
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          });
    },
  },
});

/** This job's card, as `report_options` kept it: two cots, each on its store's own page. */
const card: EvidenceItem = {
  id: "options-1",
  kind: "options",
  source: "report_options",
  text: JSON.stringify({
    heading: "Baby cots under ₹15,000",
    vertical: "product",
    offers: [
      {
        id: "p1:1",
        title: "Willow Baby Cot",
        supplier: "cots.example",
        price: { amountMinor: 929_800, currency: "INR" },
        link: "https://www.cots.example/willow",
      },
      {
        id: "p2:2",
        title: "Maple Crib",
        supplier: "cribs.example",
        price: { amountMinor: 1_249_900, currency: "INR" },
        link: "https://cribs.example/maple",
      },
    ],
  }),
};

const target = (
  name: string,
  pageText: string,
  origin = "https://www.cots.example"
): ElementTarget => ({
  role: "button",
  name,
  origin,
  enabled: true,
  pageText,
  nearText: pageText.slice(0, 120),
});

const product = target(
  "Add to cart",
  "Willow Baby Cot\n₹9,298\nIn stock\nAdd to cart"
);
const address = target(
  "Continue",
  "Delivery address\nWillow Baby Cot\nTotal ₹9,898\nContinue"
);

let session = 0;
function freshSession() {
  session += 1;
  const id = `browser-${String(session)}`;
  startRun(id, "cots.example");
  return id;
}

describe("a direct ask to go to the step before payment (W28, K9)", () => {
  beforeEach(() => {
    world.request =
      "find the best cot under ₹15k and take it to the step before payment";
    world.evidence = [card];
    world.kept = [];
    world.asked = 0;
  });

  it("covers the cart and the form steps on the pick's site, picked by the press and kept", async () => {
    const id = freshSession();
    expect(
      await passCoversPress(context, id, product, "Add to cart", decides(0.95))
    ).toBe(true);
    expect(runOf(id).offerPass).toMatchObject({
      title: "Willow Baby Cot",
      site: "cots.example",
      cap: "₹15k",
      direct: true,
    });
    expect(world.kept.map((item) => item.source)).toEqual(["direct_pass"]);
    expect(
      await passCoversPress(context, id, address, "Continue", decides(0.95))
    ).toBe(true);
    // Asked once a run, never again per press.
    expect(world.asked).toBe(1);
    // The other cot's site is not the pick's.
    expect(
      await passCoversPress(
        context,
        id,
        target("Add to cart", "Maple Crib\n₹12,499", "https://cribs.example"),
        "Add to cart",
        decides(0.95)
      )
    ).toBe(false);
    expect(
      await passCoversPress(
        context,
        id,
        target("Place order", "Willow Baby Cot\nTotal ₹9,898"),
        "Place order",
        decides(0.95)
      )
    ).toBe(false);
  });

  it("is no pass where the decision model says no, fails, or the floor finds no phrase", async () => {
    expect(
      await passCoversPress(
        context,
        freshSession(),
        product,
        "Add to cart",
        decides(0.2)
      )
    ).toBe(false);
    expect(
      await passCoversPress(
        context,
        freshSession(),
        product,
        "Add to cart",
        decides("fails")
      )
    ).toBe(false);
    world.request = "find the best cot under ₹15k";
    world.asked = 0;
    expect(
      await passCoversPress(
        context,
        freshSession(),
        product,
        "Add to cart",
        decides(0.99)
      )
    ).toBe(false);
    // The floor found nothing, so the model was never asked.
    expect(world.asked).toBe(0);
    expect(world.kept).toEqual([]);
  });

  it("holds a later run of the same job to the pick its first run kept", async () => {
    const first = freshSession();
    expect(
      await passCoversPress(
        context,
        first,
        product,
        "Add to cart",
        decides(0.95)
      )
    ).toBe(true);
    const [kept] = world.kept;
    world.evidence = [
      card,
      {
        id: "direct-pass",
        kind: "tool_result",
        source: "direct_pass",
        text: kept?.text ?? "",
      },
    ];
    world.kept = [];
    // A new run on the other cot's store: the job's pick is the first cot, so it is asked.
    const second = freshSession();
    expect(
      await passCoversPress(
        context,
        second,
        target("Add to cart", "Maple Crib\n₹12,499", "https://cribs.example"),
        "Add to cart",
        decides(0.95)
      )
    ).toBe(false);
    expect(
      await passCoversPress(
        context,
        second,
        product,
        "Add to cart",
        decides(0.95)
      )
    ).toBe(true);
    expect(runOf(second).offerPass).toMatchObject({
      title: "Willow Baby Cot",
      direct: true,
    });
    expect(world.kept).toEqual([]);
  });

  it("asks a total over their cap", async () => {
    const id = freshSession();
    expect(
      await passCoversPress(context, id, product, "Add to cart", decides(0.95))
    ).toBe(true);
    expect(
      await passCoversPress(
        context,
        id,
        target(
          "Continue",
          "Delivery address\nWillow Baby Cot\nTotal ₹15,400\nContinue"
        ),
        "Continue",
        decides(0.95)
      )
    ).toBe(false);
  });

  it("reads the ask from this job's own words alone, never from the job a follow-up carries first (K9, KX12)", async () => {
    world.request = [
      "find the best cot under ₹15k and take it to the step before payment",
      followUpLine,
      "now find a mattress that fits it",
    ].join("\n");
    expect(
      await passCoversPress(
        context,
        freshSession(),
        product,
        "Add to cart",
        decides(0.99)
      )
    ).toBe(false);
    // The floor read only this job's own words and found no phrase, so the model was never asked.
    expect(world.asked).toBe(0);
    // Their own words after the line still make the ask.
    world.request = [
      "find the best cot under ₹15k",
      followUpLine,
      "take the Willow one to the step before payment",
    ].join("\n");
    expect(
      await passCoversPress(
        context,
        freshSession(),
        product,
        "Add to cart",
        decides(0.95)
      )
    ).toBe(true);
  });

  it("takes no option read only from a search listing forward (KX12)", async () => {
    world.evidence = [
      {
        ...card,
        text: card.text.replace('"id":"p1:1"', '"id":"listing~search-1~1"'),
      },
    ];
    expect(
      await passCoversPress(
        context,
        freshSession(),
        product,
        "Add to cart",
        decides(0.95)
      )
    ).toBe(false);
  });

  it("reaches one hop from a flight pick's site and no further (K9)", async () => {
    world.request =
      "find the cheapest Delhi to Sydney fare on 18 Dec and take it to the step before payment";
    world.evidence = [
      {
        id: "options-2",
        kind: "options",
        source: "report_options",
        text: JSON.stringify({
          heading: "DEL to SYD, Fri 18 Dec",
          vertical: "flight",
          offers: [
            {
              id: "f1:1",
              title: "Skyline Air",
              supplier: "fares.example",
              price: { amountMinor: 3_870_600, currency: "INR" },
              link: "https://fares.example/del-syd",
            },
          ],
        }),
      },
    ];
    const id = freshSession();
    const fares = "Skyline Air\n₹38,706\nBook with Skyline Air";
    expect(
      await passCoversPress(
        context,
        id,
        target("Book with Skyline Air", fares, "https://fares.example"),
        "Book with Skyline Air",
        decides(0.95)
      )
    ).toBe(true);
    notePassReached(
      id,
      "https://fares.example/del-syd",
      "https://skyline.example/book"
    );
    const passengers =
      "Passenger details\nSkyline Air\nTotal ₹38,706\nContinue";
    expect(
      await passCoversPress(
        context,
        id,
        target("Continue", passengers, "https://skyline.example"),
        "Continue",
        decides(0.95)
      )
    ).toBe(true);
    // A second hop, from the airline to another site, is not the pick's one hop.
    notePassReached(
      id,
      "https://skyline.example/book",
      "https://partner.example/pay"
    );
    expect(
      await passCoversPress(
        context,
        id,
        target("Continue", passengers, "https://partner.example"),
        "Continue",
        decides(0.95)
      )
    ).toBe(false);
  });
});
