/**
 * A shopping hand-back is a card, a store's photo and `finish_task`, one call each. What it still
 * owes is read off the record (SC10), a worker near its budget is left room for all of it (SC11),
 * and what a worker stopped on a limit had found is read back for the person (SC12). Made-up pages.
 */
import { describe, expect, it } from "vitest";
import {
  cardOptionsOf,
  codeRunStartedId,
  codeSendBack,
  foundInRecord,
  handBackAskedIds,
  handBackOwed,
  keptPickList,
  pagesReadText,
  readTooLittle,
  sendBackFor,
} from "@core/orchestration/hand-back";
import { workerKinds } from "@core/orchestration/kinds";
import { decideStep } from "@core/orchestration/limits";
import type { StepDecision } from "@core/orchestration/limits";
import type { EvidenceItem, KeptOptions } from "@core/orchestration/report";
import { availableIn, offerFromKept } from "@core/turn/offer";

const shopping = workerKinds.shopping.tools;

const page = (id: string, url: string, title: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url,
  text: `${title}\n₹8,999\nIn stock`,
});

const kept: KeptOptions = {
  heading: "Baby cots",
  vertical: "product",
  offers: [
    {
      id: "1",
      title: "Comfy Baby Crib",
      supplier: "babies.example",
      price: { amountMinor: 899_900, currency: "INR" },
    },
    {
      id: "2",
      title: "Wooden Cot",
      supplier: "cots.example",
      price: { amountMinor: 1_299_900, currency: "INR" },
    },
  ],
};

const card: EvidenceItem = {
  id: "ecard",
  kind: "options",
  source: "report_options",
  text: JSON.stringify(kept),
};

const photo: EvidenceItem = {
  id: "ephoto",
  kind: "page",
  source: "show_photo",
  url: "https://babies.example/crib",
  text: "A photo from this page goes to them with the result, captioned:\nComfy Baby Crib",
};

/** The record `finish_task` writes when it sends a hand-back back. */
const asked = (id: string): EvidenceItem => ({
  id,
  kind: "tool_result",
  source: "finish_task",
  text: "sent back",
});

const pages = [
  page(
    "e1",
    "https://babies.example/crib",
    "Comfy Baby Crib | Buy cots online"
  ),
  page("e2", "https://www.cots.example/cot", "Wooden Cot"),
];

describe("what a shopping hand-back still owes (SC10)", () => {
  it("counts the card, the photo and finish_task until each is made", () => {
    const owed = (evidence: EvidenceItem[]) =>
      handBackOwed({ kind: "shopping", granted: shopping, evidence });
    // A shopping job owes no reply of run_code's, nor a run on a machine.
    const none = { reply: false, run: false };
    expect(owed([])).toEqual({ card: true, photo: true, calls: 3, ...none });
    expect(owed([...pages, card])).toEqual({
      card: false,
      photo: true,
      calls: 2,
      ...none,
    });
    expect(owed([...pages, card, photo])).toEqual({
      card: false,
      photo: false,
      calls: 1,
      ...none,
    });
    // One kept option is a line, not a card.
    const one = {
      ...card,
      text: JSON.stringify({ ...kept, offers: [kept.offers[0]] }),
    };
    expect(owed([...pages, one]).card).toBe(true);
  });

  it("owes no pictures for research, nor a tool that was not granted", () => {
    expect(
      handBackOwed({ kind: "research", granted: shopping, evidence: [] }).calls
    ).toBe(1);
    expect(
      handBackOwed({
        kind: "shopping",
        granted: ["web_search", "web_fetch", "finish_task"],
        evidence: [],
      }).calls
    ).toBe(1);
  });

  it("sends finish_task back once for the card, or once for the photo, and never twice", () => {
    const back = (evidence: EvidenceItem[], kind = "shopping") =>
      sendBackFor({ kind, granted: shopping, evidence });
    expect(back(pages)).toBe("card");
    // A card and no store photo: asked for the photo (the founder's requirement 1).
    expect(back([...pages, card])).toBe("photo");
    expect(back([...pages, card, photo])).toBeUndefined();
    // Read less than two pages: nothing to make a card from, so nothing is asked.
    expect(back(pages.slice(0, 1))).toBeUndefined();
    expect(back(pages, "research")).toBeUndefined();
    // Once sent back, for either, the next hand-back is taken whatever it holds.
    expect(back([...pages, asked(handBackAskedIds.card)])).toBeUndefined();
    expect(
      back([...pages, card, asked(handBackAskedIds.card)])
    ).toBeUndefined();
    expect(
      back([...pages, card, asked(handBackAskedIds.photo)])
    ).toBeUndefined();
    expect(handBackAskedIds.card).not.toBe(handBackAskedIds.photo);
    // Its width's send-back is one of its own three too (SC5): after it, nothing more is asked.
    expect(back([...pages, asked(handBackAskedIds.wider)])).toBeUndefined();
  });

  it("is still sent back for its card after a send-back of another kind: only its own three count (JN2)", () => {
    const back = (evidence: EvidenceItem[]) =>
      sendBackFor({ kind: "shopping", granted: shopping, evidence });
    for (const other of [
      handBackAskedIds.options,
      handBackAskedIds.rows,
      handBackAskedIds.elsewhere,
    ]) {
      expect(back([...pages, asked(other)])).toBe("card");
      expect(back([...pages, card, asked(other)])).toBe("photo");
    }
  });
});

// A worker run through the real step decision -------------------------------------------------

const handBack = ["report_options", "show_photo", "finish_task"] as const;

/**
 * A shopping worker that reads for `work` calls and then hands back one tool a call, as the tool
 * texts ask, through `decideStep` before every call. `told` is whether the step is told what the
 * hand-back still owes, as `beforeWorkerStep` does from the record.
 */
function run(input: {
  budget: number;
  work: number;
  cost: (call: number) => number;
  told: boolean;
}) {
  let spent = 0;
  let worked = 0;
  let wrapUps = 0;
  const done: string[] = [];
  for (let used = 0; used < 60; used += 1) {
    const decision: StepDecision = decideStep({
      now: 0,
      stepsUsed: used,
      stepLimit: workerKinds.shopping.stepLimit,
      deadlineAt: 1e12,
      spentMicros: spent,
      budgetMicros: input.budget,
      stepMarginMicros: 10_000,
      wrapUpMs: 20_000,
      handBackCalls: input.told ? handBack.length - done.length : undefined,
    });
    if (decision.action === "stop") {
      return { stopped: decision.reason, done, wrapUps };
    }
    if (decision.action === "wrap_up") wrapUps += 1;
    if (worked < input.work && decision.action === "go") {
      worked += 1;
    } else {
      done.push(handBack[done.length] ?? "");
    }
    spent += input.cost(used);
    if (done.length === handBack.length) return { done, wrapUps };
  }
  throw new Error("never ended");
}

describe("near its budget a shopping worker is left the whole hand-back (SC11)", () => {
  it("never stops on budget before finish_task, at any budget that holds its first step and the hand-back", () => {
    const short: string[] = [];
    for (const told of [true, false]) {
      for (let budget = 60_000; budget <= 300_000; budget += 10_000) {
        for (const cost of [10_000, 13_000, 20_000, 25_000]) {
          // The first call's cost is unknown until it is made, and only the market's margin
          // stands for it, so a budget has to hold it and the three calls of the hand-back.
          if (budget < 4 * cost) continue;
          for (const work of [1, 3, 5, 7, 9]) {
            const result = run({ budget, work, cost: () => cost, told });
            if (!result.done.includes("finish_task")) {
              short.push(
                `${String(told)} ${String(budget)} ${String(cost)} ${String(work)}`
              );
            }
          }
        }
      }
    }
    expect(short).toEqual([]);
  });

  it("below that, it still makes its card and photo before the stop, for the stop to send (SC12)", () => {
    for (const [budget, cost] of [
      [60_000, 20_000],
      [60_000, 25_000],
      [70_000, 25_000],
    ] as const) {
      const result = run({ budget, work: 3, cost: () => cost, told: true });
      expect(result.done).toEqual(["report_options", "show_photo"]);
    }
  });

  it("the founder's measured steps (13k to 20k with two 5k searches) finish 3 to 5 products with no wrap-up", () => {
    for (const products of [3, 4, 5]) {
      const result = run({
        budget: workerKinds.shopping.budgetMicros,
        work: 2 + products,
        cost: (call) => 13_000 + Math.min(call, 7) * 1000 + 2 * 5000,
        told: true,
      });
      expect(result.done).toEqual(handBack);
      expect(result.wrapUps).toBe(0);
    }
  });

  it("leaves research its two steps, as before, and owes it only finish_task", () => {
    const facts = {
      now: 0,
      stepsUsed: 2,
      stepLimit: 12,
      deadlineAt: 1e12,
      spentMicros: 40_000,
      budgetMicros: 100_000,
      stepMarginMicros: 10_000,
      wrapUpMs: 20_000,
    };
    // 40k + 2 x 20k is under 100k, and 3 x 20k would reach it.
    expect(decideStep({ ...facts, handBackCalls: 1 }).action).toBe("go");
    expect(decideStep({ ...facts, handBackCalls: 3 }).action).toBe("wrap_up");
    // Unknown counts as the whole shopping hand-back.
    expect(decideStep(facts).action).toBe("wrap_up");
    // Near the step limit it is left as many calls as the hand-back needs.
    expect(
      decideStep({ ...facts, spentMicros: 0, stepsUsed: 9, handBackCalls: 3 })
        .action
    ).toBe("wrap_up");
    expect(
      decideStep({ ...facts, spentMicros: 0, stepsUsed: 9, handBackCalls: 1 })
        .action
    ).toBe("go");
  });
});

describe("what a worker stopped on a limit had found (SC12)", () => {
  it("reads its last kept options and the pages it read, by title and site", () => {
    const found = foundInRecord([...pages, card, photo, ...pages.slice(0, 1)]);
    expect(found.options?.offers).toHaveLength(2);
    // The shop's search words after the bar go, www goes, a page read twice is one, and the
    // photo's own record is not a page it read.
    expect(found.pages).toEqual([
      { title: "Comfy Baby Crib", host: "babies.example" },
      { title: "Wooden Cot", host: "cots.example" },
    ]);
    expect(pagesReadText(found.pages)).toBe(
      "Comfy Baby Crib (babies.example); Wooden Cot (cots.example)"
    );
    expect(foundInRecord([]).options).toBeUndefined();
    // A site's block is never how far the browser got (FS8): the page before it is.
    const block = foundInRecord([
      {
        id: "p1",
        kind: "page",
        source: "browser_snapshot",
        url: "https://in.bookmyshow.com/explore/home/bengaluru",
        text: "Movies in Bengaluru | BookMyShow\nRecommended Movies",
      },
      {
        id: "p2",
        kind: "page",
        source: "browser_snapshot",
        url: "https://in.bookmyshow.com/explore/movies-bengaluru",
        text: "Attention Required! | Cloudflare\nSorry, you have been blocked",
      },
    ]);
    expect(block.reached).toEqual({
      title: "Movies in Bengaluru",
      host: "in.bookmyshow.com",
    });
  });

  it("lists the kept picks in the card's own numbered words", () => {
    const list = keptPickList(kept);
    expect(list.split("\n")[0]).toMatch(
      /^1\. Comfy Baby Crib · ₹8,999 · babies\.example/u
    );
    expect(list).toContain("2. Wooden Cot · ₹12,999 · cots.example");
  });

  it("says nothing personal from a page's title", () => {
    const found = foundInRecord([
      page("e9", "https://shop.example/a", "Order for jane@example.com"),
    ]);
    expect(pagesReadText(found.pages)).toBe("shop.example");
  });
});

/** Options as `report_options` keeps them. */
const keptAs = (set: KeptOptions, id: string): EvidenceItem => ({
  id,
  kind: "options",
  source: "report_options",
  text: JSON.stringify(set),
});

describe("the card they saw is what a yes takes (XB7, the live cot run)", () => {
  const cradles: KeptOptions = {
    heading: "Baby cradles",
    vertical: "product",
    offers: [
      {
        id: "1",
        title: "Lullabies Woodsy Electric Cradle - Grey",
        supplier: "cradleworks.example",
        price: { amountMinor: 929_800, currency: "INR" },
        link: "https://cradleworks.example/products/woodsy",
      },
      {
        id: "2",
        title: "Lullabies Smart Electric Cradle",
        supplier: "cradleworks.example",
        price: { amountMinor: 1_169_800, currency: "INR" },
        link: "https://cradleworks.example/products/smart",
      },
    ],
  };
  const later: KeptOptions = {
    heading: "Baby cradles",
    vertical: "product",
    offers: [
      {
        id: "1",
        title: "StarAndDaisy Automatic Baby Crib Cradle Swing &#8211; EC4",
        supplier: "snd.in",
        price: { amountMinor: 1_306_200, currency: "INR" },
        link: "https://snd.in/products/ec4",
      },
    ],
  };

  it("reads one worker's card, never the shorter report it made after it", () => {
    const found = foundInRecord([
      ...pages,
      keptAs(cradles, "ec1"),
      keptAs(later, "ec2"),
    ]);
    expect(found.options?.offers.map(({ title }) => title)).toEqual([
      "Lullabies Woodsy Electric Cradle - Grey",
      "Lullabies Smart Electric Cradle",
    ]);
  });

  it("reads the card across workers, and its offer numbers what the card numbers", () => {
    const chosen = cardOptionsOf([cradles, undefined, later]);
    expect(chosen).toBe(cradles);
    const offer = chosen ? offerFromKept(chosen, "a baby cradle") : undefined;
    const rows = chosen
      ? keptPickList(chosen)
          .split("\n")
          .filter((line) => /^\d+\.\s/u.test(line))
      : [];
    expect(rows).toHaveLength(2);
    expect(offer?.picks.map(({ number, title }) => [number, title])).toEqual([
      [1, "Lullabies Woodsy Electric Cradle - Grey"],
      [2, "Lullabies Smart Electric Cradle"],
    ]);
    for (const [index, row] of rows.entries()) {
      expect(row).toContain(offer?.picks[index]?.title.slice(0, 20) ?? "?");
    }
    // A single pick with no card is still taken when it is all there is.
    expect(cardOptionsOf([later])).toBe(later);
    expect(cardOptionsOf([undefined])).toBeUndefined();
  });

  it("reads a page's entities as the page shows them", () => {
    const offer = offerFromKept(later, "a baby cradle");
    expect(offer?.picks[0]?.title).toBe(
      "StarAndDaisy Automatic Baby Crib Cradle Swing – EC4"
    );
  });

  it("never offers a pick the answer itself calls out of stock", () => {
    const offer = offerFromKept(cradles, "a baby cradle");
    if (!offer) throw new Error("no offer");
    const said = [
      "1. The Lullabies Woodsy Electric Cradle is out of stock right now.",
      "2. The Smart one is in stock.",
    ];
    const left = availableIn(offer, said);
    expect(left?.picks.map(({ number }) => number)).toEqual([2]);
    expect(left?.pick).toBe(2);
    expect(availableIn(offer, ["Both are in stock."])).toBe(offer);
    expect(
      availableIn(offer, [
        "The Lullabies Woodsy Electric Cradle is sold out.",
        "The Lullabies Smart Electric Cradle is unavailable.",
      ])
    ).toBeUndefined();
  });
});

describe("reading too little for a card of 3 to 5 from two stores (CC7, F09)", () => {
  const room = {
    stepsUsed: 4,
    stepLimit: 14,
    spentMicros: 40_000,
    budgetMicros: 300_000,
  };
  const third = page("e3", "https://www.cots.example/crib-two", "Crib Two");
  const fromOneStore = [
    page("f1", "https://babies.example/crib", "Comfy Baby Crib"),
    page("f2", "https://babies.example/cot", "Comfy Cot"),
    page("f3", "https://babies.example/bassinet", "Comfy Bassinet"),
  ];

  it("reads too little below three store pages, or from one store", () => {
    expect(readTooLittle([])).toBe(true);
    expect(readTooLittle(pages)).toBe(true);
    expect(readTooLittle(fromOneStore)).toBe(true);
    expect(readTooLittle([...pages, third])).toBe(false);
    // A search result or a photo is not a store's product page read.
    const notAStorePage: EvidenceItem = {
      ...third,
      source: "web_search",
    };
    expect(readTooLittle([...pages, notAStorePage])).toBe(true);
  });

  it("sends a 2-pick read back to read more, card or no card, with room", () => {
    const back = (evidence: EvidenceItem[], withRoom = room) =>
      sendBackFor({
        kind: "shopping",
        granted: shopping,
        evidence,
        room: withRoom,
      });
    // No card yet, two store pages read: read more, then the card.
    expect(back(pages)).toBe("card_more");
    // A card of 2 kept from a read of two pages: read more too, never sent as it is.
    expect(back([...pages, card])).toBe("card_more");
    // Read enough: a missing card is asked for, a card of 2 is widened from what was read.
    expect(back([...pages, third])).toBe("card");
    expect(back([...pages, third, card])).toBe("wider");
    // No room for a round of reading: the card as before, or its photo.
    const tight = { ...room, stepsUsed: 12 };
    expect(back(pages, tight)).toBe("card");
    expect(back([...pages, card], tight)).toBe("photo");
    // Once sent back, for card_more as for the card, the next hand-back is taken.
    expect(
      back([...pages, card, asked(handBackAskedIds.card)])
    ).toBeUndefined();
  });

  it("leaves a card of three kept picks alone, however little was read", () => {
    const three = {
      ...card,
      text: JSON.stringify({
        ...kept,
        offers: [
          ...kept.offers,
          { ...kept.offers[0], id: "3", title: "Comfy Cradle" },
        ],
      }),
    };
    expect(
      sendBackFor({
        kind: "shopping",
        granted: shopping,
        evidence: [...pages, three],
        room,
      })
    ).toBe("photo");
  });
});

describe("what a code job's hand-back owes (QC2, RPL30)", () => {
  const code = workerKinds.code.tools;
  // The cold check's S04 relay: 4 of 8 steps used, 41,734 of 450,000 micros spent, 12 s in.
  const room = {
    stepsUsed: 4,
    stepLimit: workerKinds.code.stepLimit,
    spentMicros: 41_734,
    budgetMicros: workerKinds.code.budgetMicros,
    timeLeft: true,
  };
  const ran: EvidenceItem = {
    id: "e-run",
    kind: "execution",
    source: "bash",
    text: "Ran on the job's own machine (command abc): python3 review.py\nExit code 0 after 1.2 s.",
  };
  const back = (
    evidence: readonly EvidenceItem[],
    settled: { readonly ownStop: boolean } | undefined,
    withRoom: typeof room | undefined = room
  ) =>
    codeSendBack({
      kind: "code",
      granted: code,
      evidence,
      settled,
      room: withRoom,
    });

  it("sends a relay back for its run's reply as often as a go can be paid for, not once", () => {
    // S04: finish_task before run_code, then again while the code agent was still at work.
    const started: EvidenceItem = {
      id: codeRunStartedId,
      kind: "tool_result",
      source: "run_code",
      text: "run_code was called for this job.",
    };
    expect(back([], undefined)).toBe("start");
    expect(back([started], undefined, { ...room, stepsUsed: 5 })).toBe("wait");
    expect(back([started], undefined, { ...room, stepsUsed: 6 })).toBe("wait");
    expect(handBackOwed({ kind: "code", granted: code, evidence: [] })).toEqual(
      expect.objectContaining({ reply: true, run: false, calls: 1 })
    );
  });

  it("takes the hand-back as it is where no go and hand-back can be paid for or run", () => {
    expect(back([], undefined, { ...room, stepsUsed: 7 })).toBeUndefined();
    expect(
      back([], undefined, { ...room, spentMicros: room.budgetMicros - 1 })
    ).toBeUndefined();
    expect(back([], undefined, { ...room, timeLeft: false })).toBeUndefined();
    expect(
      codeSendBack({ kind: "code", granted: code, evidence: [] })
    ).toBeUndefined();
  });

  const replied = { ownStop: false };

  it("sends a reply that nothing on its machine backs back once to run there", () => {
    // Claims, or the after run's S12: no claim and one gap, "The clauses ... could not be
    // verified", with no file brought in.
    expect(back([], replied)).toBe("run");
    const runAsked: EvidenceItem = {
      id: handBackAskedIds.run,
      kind: "tool_result",
      source: "finish_task",
      text: "The hand-back was sent back once to run its code on its machine.",
    };
    expect(back([runAsked], replied)).toBeUndefined();
  });

  it("owes nothing once a reply that ran on its machine, or our own stop line, is on its record", () => {
    expect(back([ran], replied)).toBeUndefined();
    // A held, stopped or failed run says why in our words: no go of the relay's changes that.
    expect(back([], { ownStop: true })).toBeUndefined();
    // Another kind owes no reply of run_code's, whatever its record.
    expect(
      codeSendBack({
        kind: "research",
        granted: workerKinds.research.tools,
        evidence: [],
        room,
      })
    ).toBeUndefined();
  });

  // The cold check of RPL30, other shapes than the samples': read off the record's kinds, never words.
  it("reads any work on its machine as a run, and owes nothing of a kind not granted run_code", () => {
    // A file brought in and read, with nothing run: its claims rest on the file it read.
    const brought: EvidenceItem = {
      id: "e-read",
      kind: "file_readback",
      source: "bring_file",
      text: "rent.csv: 36 rows.",
    };
    expect(back([brought], replied)).toBeUndefined();
    // A second reply after a send-back for the run, with room to spare: once only, never a loop.
    const sentOnce: EvidenceItem = {
      id: handBackAskedIds.run,
      kind: "tool_result",
      source: "finish_task",
      text: "The hand-back was sent back once to run its code on its machine.",
    };
    expect(
      back([sentOnce], replied, { ...room, stepsUsed: 1 })
    ).toBeUndefined();
    // A code job whose grant has no run_code owes neither a reply nor a run.
    expect(
      handBackOwed({ kind: "code", granted: ["finish_task"], evidence: [] })
    ).toEqual(expect.objectContaining({ reply: false, run: false }));
    expect(
      codeSendBack({
        kind: "code",
        granted: ["finish_task"],
        evidence: [],
        room,
      })
    ).toBeUndefined();
  });
});
