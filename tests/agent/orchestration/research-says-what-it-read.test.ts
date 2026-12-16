/**
 * What was read is said (JDG9 to JDG12): a research claim whose figures its cited page writes is read
 * where the page writes them. Each case is a claim of the replays of 3 December (S05, the business
 * bank accounts; S19, GST on software exports) with its page's own words, and each is paired with a
 * wrong figure of the same shape that is still never said plainly. The decision layer is stood in
 * for by a careful reader: a claim is a yes only where every amount it states stands in the words
 * it was shown.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { asWrittenChance } from "@tests/helpers/careful-reader";
import type { DecideRequest, DecideResult } from "@core/ports/llm";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";

interface State {
  asked: DecideRequest[];
  /** The chance of yes for a working's question; unset is no answer. */
  working: number | undefined;
}
const state = vi.hoisted((): State => ({ asked: [], working: undefined }));

/** Every text part a call was handed, as one text. */
const wordsOf = (request: DecideRequest) =>
  request.input
    .flatMap((message) =>
      message.content.flatMap((part) =>
        part.type === "text" ? [part.text] : []
      )
    )
    .join("\n");

/** A careful reader: claim N is a yes only where each amount it writes stands in its sources. */
function claimChance(input: string, place: number) {
  const entries = (/<claims>([\s\S]*?)<\/claims>/u.exec(input)?.[1] ?? "")
    .split(/\n(?=\d+\. <claim>)/u)
    .map((entry) => entry.trim());
  const entry = entries.find((each) => each.startsWith(`${String(place)}. `));
  if (entry === undefined) return undefined;
  const claim = /<claim>([\s\S]*?)<\/claim>/u.exec(entry)?.[1] ?? "";
  const sources = [...entry.matchAll(/<source>([\s\S]*?)<\/source>/gu)]
    .map((found) => found[1] ?? "")
    .join("\n");
  const amounts =
    claim.match(/₹[\d,]+|\d[\d,.]*\s?USD|(?<![\w-])\d+[A-Z](?!\w)/gu) ?? [];
  return amounts.every((amount) => sources.includes(amount)) ? 0.95 : 0.05;
}

vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      contentScreen: {},
      llm: {
        decide: async (request: DecideRequest): Promise<DecideResult> => {
          state.asked.push(request);
          const input = wordsOf(request);
          return {
            answers: request.questions.flatMap(({ id }) => {
              const claimAt = /^claim_stated_(\d+)$/u.exec(id)?.[1];
              const chance =
                claimAt === undefined
                  ? state.working
                  : claimChance(input, Number(claimAt));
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
    held: () => false,
    seen: async () => undefined,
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

const job = {
  taskId: "00000000-0000-4000-8000-000000000005",
  market: "in",
  channel: "telegram",
  subjectHash: "h",
  traceId: "t",
  request:
    "Compare the 5 best business bank accounts for a small software company in India that bills US clients. Give me a table with sources and your one pick.",
};

const research = (claims: readonly WorkerClaim[], pages: EvidenceItem[]) =>
  figuresReadAsClaimed(job, claims, pages, "research");

/** Whether any call asked a claim whole. */
const askedWhole = () =>
  state.asked.some((call) =>
    call.questions.some(({ id }) => id.startsWith("claim_stated_"))
  );

beforeEach(() => {
  state.asked = [];
  state.working = undefined;
});

/** The Kotak fees claim, with its penalty below half the requirement. */
const said = (penalty: string): WorkerClaim => ({
  text: `Kotak Startup Regular lists ₹50,000 quarterly average balance and post-waiver penalties of ${penalty} per quarter below half the requirement or ₹1,500 per quarter from half to below the requirement.`,
  evidence: ["esew2wl"],
});

/** The GST refund FAQ claim, with its GSTR-1 table. */
const table = (written: string): WorkerClaim => ({
  text: `The GST Portal ITC refund FAQ identifies Table ${written} of GSTR-1 for export invoice details and requires BRC/FIRC for the export-of-services ITC refund claim in RFD-01.`,
  evidence: ["e19mpp9l"],
});

/** The LUT form claim, with its witnesses. */
const witnesses = (count: string): WorkerClaim => ({
  text: `The LUT form asks for the financial year, declarations, ${count} witnesses and an authorised signatory; the portal generates an ARN upon filing.`,
  evidence: ["ey68php"],
});

/** The Payoneer fees claim, with its withdrawal range. */
const fee = (range: string): WorkerClaim => ({
  text: `Payoneer India lists ${range} for withdrawal to an Indian bank and a 29.95 USD annual account fee.`,
  evidence: ["ehiduca"],
});

describe("a figure its page writes in its label is read where the page writes it (JDG11)", () => {
  // The Kotak fees page as the replay's reader kept it: its menu first, the table after.
  const menu = Array.from(
    { length: 40 },
    (_, at) => `Personal | Business | NRI | Loans ${String(at + 1)} |`
  ).join(" ");
  const fees: EvidenceItem = {
    id: "esew2wl",
    kind: "page",
    source: "web_fetch",
    url: "https://www.kotak.bank.in/en/business/accounts/current-accounts/start-up-regular/fees-and-charges.html",
    text: `${menu} Startup Regular Current Account | Average Quaterly Balance - ₹50,000 | Non Maintenance | Non-maintainance charges per quarter: | AQB ‹ 50% of the required Product AQB: ₹2,500 | AQB ›=50% but ‹ 100% of the required Product AQB: ₹1,500 | Cash Transactions | Charges effective from 1st May, 2026 | ${menu}`,
  };

  it("shows the reader the table, not the menu, and the claim is said plainly", async () => {
    const claim = said("₹2,500");
    const read = await research([claim], [fees]);
    expect(read.has(claim)).toBe(true);
    const shown = state.asked.map(wordsOf).join("\n");
    expect(shown).toContain("Average Quaterly Balance - ₹50,000");
  });

  it("shows the place a figure of the same value is written, whatever its period, where none states it exactly (JDG11, the cold check)", async () => {
    const page: EvidenceItem = {
      id: "eaqb",
      kind: "page",
      source: "web_fetch",
      url: "https://www.kotak.bank.in/en/business/accounts/current-accounts/start-up-regular/fees-and-charges.html",
      text: `${Array.from({ length: 30 }, () => "Startup account | Open an account | Startup offers |").join(" ")} Product requirement | AQB: INR 50000 | Non Maintenance | ${menu}`,
    };
    const claim: WorkerClaim = {
      text: "The startup account needs ₹50,000 each quarter on average.",
      evidence: ["eaqb"],
    };
    await research([claim], [page]);
    expect(state.asked.map(wordsOf).join("\n")).toContain("AQB: INR 50000");
  });

  it("shows a claim with no figure the places its names are, as the judge is shown them, not the page's menu alone (JDG11, the cold check)", async () => {
    const page: EvidenceItem = {
      id: "evisit",
      kind: "page",
      source: "web_fetch",
      url: "https://www.kotak.bank.in/en/business/accounts/current-accounts/start-up-regular.html",
      text: `${menu} Startup Regular documents in-person verification : The executive will visit your business address to verify documents. ${menu}`,
    };
    const claim: WorkerClaim = {
      text: "For Startup Regular, an executive visits the business address to verify documents before activation.",
      evidence: ["evisit"],
    };
    await research([claim], [page]);
    expect(state.asked.map(wordsOf).join("\n")).toContain(
      "The executive will visit your business address"
    );
  });

  it.each([
    ["off by a digit", "₹2,050"],
    ["last year's fee, on no page", "₹2,000"],
  ])("still marks a penalty %s", async (_, penalty) => {
    const claim = said(penalty);
    const read = await research([claim], [fees]);
    expect(read.has(claim)).toBe(false);
  });
});

describe("a token the reader could not class is found where its page writes it the same (JDG10)", () => {
  const faq: EvidenceItem = {
    id: "e19mpp9l",
    kind: "page",
    source: "web_fetch",
    url: "https://tutorial.gst.gov.in/userguide/refund/Refund_of_ITC_paid_on_Exports_of_Goods_and_Services_without_payment_of_Integrated_Tax.htm",
    text: "8. The Invoice details given under Form GSTR-1 (Table 6A of Form GSTR-1) and as given in refund statement must be same. In case of export of services, they should have obtained FIRC/BRC from the concerned bank. 1. You have to file refund application in Form GST RFD-01 at GST Portal.",
  };

  it("reads a table its page names the same where the page names it, never the claim whole, and a yes says it plainly (JDG14)", async () => {
    state.working = 0.95;
    const claim = table("6A");
    const read = await research([claim], [faq]);
    expect(read.has(claim)).toBe(true);
    expect(askedWhole()).toBe(false);
    expect(state.asked.map(wordsOf).join("\n")).toContain(
      "Table 6A of Form GSTR-1"
    );
  });

  it.each([
    [
      "a code of the neighbouring row",
      "Government staff must attach Annexure 6A.",
      "Annexure 6A is for minors; Annexure 6B is for government staff.",
    ],
    [
      "a decimal-comma price of the neighbouring row",
      "In the EU, Business costs 11,50 € per user per month.",
      "EU prices (VAT excl.): Starter 11,50 € per user/month; Pro 27,90 € per user/month; Business 46,90 € per user/month.",
    ],
  ])(
    "never says %s plainly on code alone: the decision layer reads it, and its no marks it (JDG14)",
    async (_, text, page) => {
      state.working = 0.05;
      const claim: WorkerClaim = { text, evidence: ["eneighbour"] };
      const read = await research(
        [claim],
        [
          {
            id: "eneighbour",
            kind: "page",
            source: "web_fetch",
            url: "https://example.com/fees",
            text: page,
          },
        ]
      );
      expect(state.asked.length).toBeGreaterThan(0);
      expect(read.has(claim)).toBe(false);
    }
  );

  it("never says another table plainly", async () => {
    const claim = table("6B");
    const read = await research([claim], [faq]);
    expect(read.has(claim)).toBe(false);
  });

  const lut: EvidenceItem = {
    id: "ey68php",
    kind: "page",
    source: "web_fetch",
    url: "https://tutorial.gst.gov.in/userguide/refund/Furnishing_of_Letter_of_Undertaking.htm",
    text: "4. Form GST RFD-11 is displayed. Select the financial year for which LUT is applied for. 7. In the Name, Address and occupation of the independent and reliable witnesses section, enter the name and address of 2 witnesses. The system generates an ARN and displays a confirmation message.",
  };

  it("reads a number in words at the place its page writes it in digits, never the claim whole", async () => {
    state.working = 0.95;
    const claim = witnesses("two");
    const read = await research([claim], [lut]);
    expect(read.has(claim)).toBe(true);
    expect(askedWhole()).toBe(false);
    expect(state.asked.map(wordsOf).join("\n")).toContain("2 witnesses");
  });

  it("asks a number in words the page writes as another the claim whole, and a no marks it", async () => {
    state.working = 0.95;
    const claim = witnesses("three");
    await research([claim], [lut]);
    expect(askedWhole()).toBe(true);
  });
});

describe("a range's bare end takes the mark of its other end (JDG9)", () => {
  const pricing: EvidenceItem = {
    id: "ehiduca",
    kind: "page",
    source: "web_fetch",
    url: "https://www.payoneer.com/en-in/about/pricing/",
    text: "Withdraw to your local bank account | 1% - 4% | Currency conversion fee | 29.95 USD | Annual account fee, charged only if you receive less than 6,000 USD in any 12 consecutive months.",
  };

  it("finds 1–4% where the page writes 1% - 4%", async () => {
    state.working = 0.95;
    const claim = fee("1–4%");
    const read = await research([claim], [pricing]);
    expect(read.has(claim)).toBe(true);
    expect(askedWhole()).toBe(false);
  });

  it.each([
    ["off by a digit", "2–4%"],
    ["in another unit", "1–4 USD"],
  ])("never finds a range %s", async (_, range) => {
    state.working = 0.95;
    const claim = fee(range);
    await research([claim], [pricing]);
    expect(askedWhole()).toBe(true);
  });
});

describe("a figure a page writes in several places is read where the claim's words are (JDG12)", () => {
  const menu = Array.from(
    { length: 30 },
    (_, at) => `Cards | Loans | Offers ${String(at + 1)} |`
  ).join(" ");
  // The Kotak startup page as the second replay kept it: a cash line first, the deposit after.
  const kotak: EvidenceItem = {
    id: "e8u5znx",
    kind: "page",
    source: "web_fetch",
    url: "https://www.kotak.bank.in/en/business/accounts/current-accounts/start-up-regular.html",
    text: `The regular account offers free cash withdrawals of up to ₹50,000 per day. | ${menu} | Documents in-person verification : The executive will visit your business address to verify documents. | Initial deposit : Transfer the initial deposit of ₹50,000 to the account. | ${menu}`,
  };
  const lut: EvidenceItem = {
    id: "e1dx1mg1",
    kind: "page",
    source: "web_fetch",
    url: "https://tutorial.gst.gov.in/userguide/refund/Furnishing_of_Letter_of_Undertaking.htm",
    text: `5. Click the Choose File button to upload the previous LUT. Maximum file size for upload is 2 MB. ${menu} 7. In the Name, Address and occupation of the independent and reliable witnesses section, enter the name and address of 2 witnesses.`,
  };

  it("reads ₹50,000 initial funding at the deposit, not the cash line", async () => {
    state.working = 0.95;
    const claim: WorkerClaim = {
      text: "Kotak Startup Regular Current Account requires ₹50,000 initial funding before activation.",
      evidence: ["e8u5znx"],
    };
    const read = await research([claim], [kotak]);
    const shown = state.asked.map(wordsOf).join("\n");
    expect(shown).toContain("initial deposit of ₹50,000");
    expect(shown).not.toContain("per day");
    expect(read.has(claim)).toBe(true);
  });

  it("reads two witnesses at the witnesses, not the file size", async () => {
    state.working = 0.95;
    const claim: WorkerClaim = {
      text: "The LUT form asks for the financial year, declarations and two witnesses.",
      evidence: ["e1dx1mg1"],
    };
    await research([claim], [lut]);
    const shown = state.asked.map(wordsOf).join("\n");
    expect(shown).toContain("2 witnesses");
    expect(shown).not.toContain("2 MB");
  });

  it("finds no place for a deposit the page never states, and asks the claim whole", async () => {
    state.working = 0.95;
    const claim: WorkerClaim = {
      text: "Kotak Startup Regular Current Account requires ₹5,000 initial funding before activation.",
      evidence: ["e8u5znx"],
    };
    const read = await research([claim], [kotak]);
    expect(askedWhole()).toBe(true);
    expect(read.has(claim)).toBe(false);
  });
});

describe("the lanes' careful reader reads a number in words at its place with the claim's links as their labels (JDG15)", () => {
  // 49's variant on e2e-async: the page holds both facts, and the claim's link is to a form a search
  // only listed. Since JDG10 its "two" is read at the page's "every two months" (`working_holds_N`),
  // not the claim whole, and the reader answers that question as it answers the claim's (OWN203).
  const vat: EvidenceItem = {
    id: "evat3",
    kind: "page",
    source: "web_fetch",
    url: "https://revenue-ie.example/vat3",
    text: "VAT3 return: a VAT-registered business files it every two months, by the 23rd day of the month after the period, on the Revenue Online Service.",
  };
  const claim: WorkerClaim = {
    text: "[Form VAT3](https://elsewhere-ie.example/vat3.pdf) is filed every two months, by the 23rd day of the month after the period.",
    evidence: ["evat3"],
  };

  it("answers yes to the page's own words, and no to a claim stating more than they do", async () => {
    await research([claim], [vat]);
    const asked = state.asked.find((call) =>
      call.questions.some(({ id }) => id === "working_holds_1")
    );
    expect(askedWhole()).toBe(false);
    const words = asked === undefined ? "" : wordsOf(asked);
    expect(asWrittenChance("working_holds_1", words)).toBe(0.95);
    // The address is read as its label, never as a licence: a day the page does not write is a no.
    expect(
      asWrittenChance(
        "working_holds_1",
        words.replace(
          "by the 23rd day of the month after the period.</claim>",
          "by the 25th day of the month after the period.</claim>"
        )
      )
    ).toBe(0.05);
  });
});
