/**
 * A yes to our own offer runs it in code (decision CC1): the offer kept as data, a bare yes in the
 * languages people write here, a number from the card, the typed question for anything else, and
 * the job a yes starts, every word of it code's. Made-up stores and links.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { asksForSiteWork } from "@core/browser/loop";
import { piecesText } from "@core/orchestration/job-words";
import type { KeptOptions } from "@core/orchestration/report";
import { taskCopySchema } from "@core/control-plane/types";
import {
  isBareYes,
  ledBy,
  offerFromKept,
  offerJob,
  offerQuestionIds,
  offerQuestions,
  offerReplyOf,
  offerState,
  openOfferSchema,
  pickNamed,
  readOfferReply,
} from "@core/turn/offer";
import type { OpenOffer } from "@core/turn/offer";
import { offerNote } from "@tests/helpers/turn-notes";

const cots: KeptOptions = {
  heading: "Auto-swing cots",
  vertical: "product",
  offers: [
    {
      id: "a:1",
      title: "Cradlewise Smart Crib",
      supplier: "Cradlewise",
      price: { amountMinor: 15_490_000, currency: "INR" },
      link: "https://cradles.example/products/smart-crib?utm_source=search&variant=42",
    },
    {
      id: "b:1",
      title: "Cradleworks Lullabies Auto Swing Cradle",
      supplier: "cradleworks-store.example",
      price: { amountMinor: 1_299_900, currency: "INR" },
      link: "https://cradleworks-store.example/p/lullabies",
    },
    {
      id: "c:1",
      title: "A cot with no page",
      supplier: "nowhere.example",
    },
  ],
};

const offer: OpenOffer = (() => {
  const made = offerFromKept(cots, "baby cot");
  if (!made) throw new Error("no offer");
  return made;
})();

describe("the offer kept as data (CC1)", () => {
  it("holds each pick with its number, store and the page it was read on, trackers off", () => {
    expect(offer).toEqual({
      kind: "checkout",
      label: "baby cot",
      pick: 1,
      picks: [
        {
          number: 1,
          title: "Cradlewise Smart Crib",
          site: "Cradlewise",
          link: "https://cradles.example/products/smart-crib?variant=42",
          price: "₹154,900",
        },
        {
          number: 2,
          title: "Cradleworks Lullabies Auto Swing Cradle",
          site: "cradleworks-store.example",
          link: "https://cradleworks-store.example/p/lullabies",
          price: "₹12,999",
        },
      ],
    });
    // Read back from the database as it was written, and nothing else reads as one.
    expect(
      openOfferSchema.safeParse(JSON.parse(JSON.stringify(offer))).data
    ).toEqual(offer);
    expect(openOfferSchema.safeParse({ kind: "pay", picks: [] }).success).toBe(
      false
    );
  });

  it("keeps a flight's times and stops, and offers nothing a yes could not open", () => {
    const flight = offerFromKept(
      {
        heading: "DEL to SYD",
        vertical: "flight",
        offers: [
          {
            id: "f:1",
            title: "Air India",
            supplier: "Air India",
            price: { amountMinor: 6_512_300, currency: "INR" },
            startsAt: "2026-12-04T21:40",
            endsAt: "2026-12-06T07:05",
            stops: 1,
            link: "https://flights.example/search?tfs=abc",
          },
        ],
      },
      "Delhi to Sydney flight"
    );
    expect(flight?.kind).toBe("flight");
    expect(flight?.picks[0]?.facts).toBe("21:40–07:05, 1 stop");
    expect(
      offerFromKept(
        {
          ...cots,
          offers: cots.offers.map((option) => ({ ...option, link: undefined })),
        },
        "x"
      )
    ).toBeUndefined();
    expect(offerFromKept({ ...cots, vertical: "place" }, "x")).toBeUndefined();
  });
});

describe("a yes, read by code", () => {
  it.each([
    "yes",
    "Yup",
    "yupp!",
    "Yes please",
    "sure",
    "ok",
    "OK.",
    "do it",
    "go ahead",
    "yeah go ahead",
    "👍",
    "yup 👍",
    "haan",
    "haan kar do",
    "हाँ",
    "ठीक है",
    "sí",
    "dale",
    "oui",
    "vas-y",
    "ja",
    "はい",
    "네",
    "好的",
    "نعم",
  ])("%s is a yes", (said) => {
    expect(isBareYes(said)).toBe(true);
    expect(readOfferReply(said, offer)).toEqual({ kind: "run", pick: 1 });
  });

  it.each([
    "no",
    "not now",
    "nah",
    "thanks",
    "nice",
    "perfect",
    "what's the delivery time?",
    "yes but in white",
    "is it safe for a newborn?",
  ])("%s is not a bare yes", (said) => {
    expect(isBareYes(said)).toBe(false);
  });

  it.each([
    ["2", 2],
    ["#2", 2],
    ["option 2", 2],
    ["take 2", 2],
    ["go with 2", 2],
    ["yes 2 please", 2],
    ["the second one", 2],
    ["2nd", 2],
    ["1", 1],
    ["first", 1],
  ])("%s takes pick %i", (said, number) => {
    expect(pickNamed(said, offer)).toBe(number);
    expect(readOfferReply(said, offer)).toEqual({ kind: "run", pick: number });
  });

  it("takes no number the card does not have, and leaves anything else to the question", () => {
    expect(pickNamed("3", offer)).toBeUndefined();
    expect(pickNamed("no thanks", offer)).toBeUndefined();
    expect(readOfferReply("3", offer)).toBeUndefined();
    expect(readOfferReply("yes but the cheaper one", offer)).toBeUndefined();
  });
});

/** The decision layer's answers to the offer question, as a vendor gives them. */
const answers = (
  takes: string,
  chance: number,
  which?: { value: string; chance: number }
) => [
  {
    id: offerQuestionIds.accepts,
    value: takes,
    options: { [takes]: chance },
  },
  ...(which
    ? [
        {
          id: offerQuestionIds.which,
          value: which.value,
          options: { [which.value]: which.chance },
        },
      ]
    : []),
];

describe("the question, for what the list cannot settle", () => {
  it("runs a clear yes, a clear other pick, and goes on with a change", () => {
    expect(offerReplyOf(answers("accepts", 0.92), offer)).toEqual({
      kind: "run",
      pick: 1,
    });
    expect(
      offerReplyOf(
        answers("picks_another", 0.85, { value: "2", chance: 0.9 }),
        offer
      )
    ).toEqual({ kind: "run", pick: 2 });
    // Another pick, but which one nobody could say: the model reads it with the offer in front.
    expect(
      offerReplyOf(
        answers("picks_another", 0.85, { value: "2", chance: 0.4 }),
        offer
      )
    ).toEqual({ kind: "change" });
    expect(offerReplyOf(answers("accepts_with_a_change", 0.8), offer)).toEqual({
      kind: "change",
    });
  });

  it("runs nothing on an unsure, refused or missing answer", () => {
    expect(offerReplyOf(answers("accepts", 0.55), offer)).toEqual({
      kind: "other",
    });
    expect(offerReplyOf(answers("something_else", 0.9), offer)).toEqual({
      kind: "other",
    });
    expect(
      offerReplyOf(
        [{ id: offerQuestionIds.accepts, value: "accepts", refused: true }],
        offer
      )
    ).toEqual({ kind: "other" });
    expect(offerReplyOf([], offer)).toEqual({ kind: "other" });
  });

  it("asks over the offer as they read it and their reply, each pick a choice", () => {
    const [takes, which] = offerQuestions(seedPrompts, offer);
    expect(takes?.kind).toBe("choice");
    expect(
      which?.kind === "choice" ? which.options.map(({ value }) => value) : []
    ).toEqual(["1", "2", "not_said"]);
    const state = offerState({
      offerLine: "The assistant offered to open the store.",
      offer,
      reply: "yes but in white",
    });
    expect(state.offer).toContain(
      "2. Cradleworks Lullabies Auto Swing Cradle · ₹12,999 · cradleworks-store.example"
    );
    expect(state.latest_message).toBe("yes but in white");
  });
});

describe("what a yes starts", () => {
  it("opens the pick's own page and goes as far as the step before payment, never paying", () => {
    const job = offerJob(offer, 2);
    // What it is told and asked, as its row keeps them: each a seed's words (PRG239).
    const assignment = job ? piecesText(seedPrompts, job.told) : "";
    const request = job ? piecesText(seedPrompts, job.asked) : "";
    expect(assignment).toContain(
      "Open https://cradleworks-store.example/p/lullabies"
    );
    expect(assignment).toContain("step before payment");
    expect(assignment).toContain("Never pay, never enter a card");
    expect(job?.vouchedHosts).toEqual(["cradleworks-store.example"]);
    expect(job?.label).toBe("Cradleworks Lullabies Auto Swing Cradle");
    // What the judge reads as the ask is work on a site, so the browser is theirs (RC3).
    expect(asksForSiteWork(request)).toBe(true);
    // A number the card does not have takes its first.
    expect(offerJob(offer, 5)?.pick.number).toBe(1);
  });

  it("names a flight's site by the search it opens and the fare by its times, never the airline twice (19, SXS2-P3-4)", () => {
    // The acceptance run's 19: "On it: opening IndiGo to take IndiGo to the step before payment".
    const fares = offerFromKept(
      {
        heading: "BLR to GOI, Fri 18 Dec",
        vertical: "flight",
        offers: [
          {
            id: "f:1",
            title: "IndiGo",
            supplier: "IndiGo",
            price: { amountMinor: 1_917_600, currency: "INR" },
            startsAt: "2026-12-18T15:30",
            endsAt: "2026-12-18T16:50",
            stops: 0,
            link: "https://www.google.com/travel/flights/search?tfs=CBwQAhoeEgoyMDI2LTEyLTE4&curr=INR",
          },
        ],
      },
      "Bengaluru to Goa"
    );
    const job = fares === undefined ? undefined : offerJob(fares, 1);
    expect(job?.site).toBe("google.com");
    expect(job?.item).toBe("IndiGo (15:30–16:50, nonstop)");
    const line = taskCopySchema
      .parse({})
      .offerTaken.replaceAll("{{site}}", job?.site ?? "")
      .replaceAll("{{item}}", job?.item ?? "");
    expect(line).toBe(
      "On it: opening google.com to take IndiGo (15:30–16:50, nonstop) to the step before payment. Nothing gets paid."
    );
    // A store's pick still opens on the store it was read on, under its own name.
    expect(offerJob(offer, 2)?.site).toBe(offer.picks[1]?.site);
  });

  it("tells a turn it did not run the offer what each pick is, and that can't is never the answer", () => {
    const note = offerNote(offer, "change");
    expect(note).toContain("https://cradleworks-store.example/p/lullabies");
    expect(note).toContain("start_task now with kind browser");
    expect(note).toContain("Never say you can't");
    expect(offerNote(offer, "other")).toContain("the offer stays open");
  });

  it("shows the model a plan offer's values to start with, never the plan our code binds (SXSY2-15)", () => {
    const plan = JSON.stringify({
      options: ["Granola", "Otter"],
      items: [{ name: "Pricing per seat", columns: [] }],
    });
    const note = offerNote(
      {
        action: "tool",
        tool: "start_task",
        label: "Notetaker deep dive",
        line: "Here's my plan: Granola and Otter, each checked for Pricing per seat.",
        slots: {
          scope: "plan",
          kind: "research",
          label: "Notetaker deep dive",
          assignment: "Compare Granola and Otter.",
          plan,
        },
      },
      "run"
    );
    expect(note).toContain("call start_task with these values");
    expect(note).toContain("Compare Granola and Otter.");
    expect(note).not.toContain('"plan":');
    expect(note).not.toContain('\\"options\\"');
  });
});

describe("the offer follows the words before it", () => {
  it("takes the pick the answer leads with, and the card's first otherwise", () => {
    expect(
      ledBy(offer, "2. Cradleworks, best rated.\n1. Cradlewise").pick
    ).toBe(2);
    expect(ledBy(offer, "Cradlewise is the pick.").pick).toBe(1);
    expect(ledBy(offer, "5. A cot the card does not have").pick).toBe(1);
  });

  it('reads a lead in words, "Pick 5,", or the pick its first sentence names (flight2, XD11)', () => {
    const fares: OpenOffer = {
      ...offer,
      kind: "flight",
      picks: [1, 2, 3, 4, 5].map((number) => ({
        number,
        title:
          number === 5
            ? "Air India nonstop Friday"
            : `IndiGo connection ${String(number)}`,
        site: "google.com",
        link: `https://www.google.com/travel/flights/booking?tfs=${String(number)}`,
        price: "₹68,000",
      })),
    };
    expect(
      ledBy(
        fares,
        "Pick 5, Air India: it's nonstop, under budget and flies Friday."
      ).pick
    ).toBe(5);
    expect(ledBy(fares, "Option 3: the cheapest.").pick).toBe(3);
    expect(ledBy(fares, "#4 is the one I'd take.").pick).toBe(4);
    expect(ledBy(fares, "I'd go with 2, it lands earliest.").pick).toBe(2);
    expect(
      ledBy(
        fares,
        "The Air India nonstop Friday flight is best. IndiGo connection 1 is cheaper."
      ).pick
    ).toBe(5);
    // A figure is not a lead: "Pick 50" names no pick, and a price never does.
    expect(ledBy(fares, "Pick 50 minutes of layover at most.").pick).toBe(1);
    expect(ledBy(fares, "₹68,000 for all of them.").pick).toBe(1);
  });
});
