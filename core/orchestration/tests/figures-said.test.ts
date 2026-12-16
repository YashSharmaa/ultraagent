/**
 * OWN90, OWN91: what is said of a job's figures, read by the one reader of figures. The second
 * attack round's p4 broke both token lists: a refused "A$15" written "AUD 15" or "15 Australian
 * dollars" went out marked, and on their own records "CHF 9,999", "9,999 rupees", "11.55pm" and
 * "noon" passed unchecked, and "A$4,500" stood on an invoice id "INV-4500". Each probe is a case,
 * by its class. Made-up mail and pages.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerClaim } from "../report";
import {
  doubtStatesWhatWasRead,
  statesARefusedFigure,
  workOutNotShownPrefix,
  workOutRefusedPrefix,
  workOutRefusedSource,
} from "../fan-in";

const claim = (text: string): WorkerClaim => ({ text, evidence: [] });

const refusedA15: EvidenceItem = {
  id: "r1",
  kind: "tool_result",
  source: workOutRefusedSource,
  text: `${workOutRefusedPrefix}"A$15"`,
};
const tally: EvidenceItem = {
  id: "tally",
  kind: "page",
  source: "web_fetch",
  text: "Tallyhub costs A$12.50 per user per month.",
};

describe("a figure our code refused is taken out however it is written (OWN91)", () => {
  it("finds the refused A$15 in every form of its currency, and in a mark that could be it", () => {
    for (const text of [
      "At A$15 per user, 25 users would come to A$4,500 a year.",
      "At AUD 15 per user, 25 users would come to AUD 4,500 a year.",
      "At 15 Australian dollars per user, 25 users come to 4,500 dollars a year.",
      "At $15 per user, 25 users would come to $4,500 a year.",
      "At A$15.00 per user, 25 users would come to A$4,500 a year.",
      "At 15 AUD a user it is dearer.",
      "At 15 dollars a user it is dearer.",
      // Every token is weighed, a range's ends and a sign beside it included (sb-fix-1, F8).
      "Plans run from A$10 to A$15 a user.",
    ]) {
      expect(statesARefusedFigure(claim(text), [tally, refusedA15])).toBe(true);
    }
  });

  it("never takes a count, another currency, or a range's end for it, and takes nothing with no refusal", () => {
    for (const text of [
      "Teams of 15 users get a discount.",
      "At €15 a user it is dearer.",
    ]) {
      expect(statesARefusedFigure(claim(text), [tally, refusedA15])).toBe(
        false
      );
    }
    expect(
      statesARefusedFigure(
        claim("Tallyhub for 25 users comes to A$4,500 a year."),
        [tally]
      )
    ).toBe(false);
  });
});

describe("on their own records, every amount and time is one a read writes (OWN90)", () => {
  const mail: EvidenceItem = {
    id: "mail",
    kind: "connector",
    source: "gmail-read-thread",
    text: "Ridgeway Builders: invoice INV-4500 for A$1,200, due 12 December. Sent 11:55 PM",
  };
  const request = "how much do I owe ridgeway in total?";
  const holds = (text: string, evidence: readonly EvidenceItem[] = [mail]) =>
    doubtStatesWhatWasRead(claim(text), evidence, request);

  it("cuts what no read writes, in any form: an id's digits, another currency, a word for a currency, a time however written", () => {
    for (const text of [
      "You owe Ridgeway A$4,500 in total.",
      "You owe Ridgeway 4,500 dollars in total.",
      "You owe Ridgeway Rs 4500/- in total.",
      "You owe Ridgeway CHF 9,999.",
      "You owe Ridgeway 9,999 rupees.",
      "You owe Ridgeway A$9.9k.",
      "You owe Ridgeway A$9,999.",
      "Tom is free from 11.55am Sunday.",
      "Tom is free from noon Sunday.",
      "It grew 14 per cent.",
      // A count is checked as any figure is (sb-fix-1, F1): no read writes "1".
      "Ridgeway's 1 open invoice is A$1,200.00.",
    ]) {
      expect(holds(text)).toBe(false);
    }
  });

  it("cuts a figure the reader cannot class, which nobody checked", () => {
    for (const text of [
      "You owe Ridgeway €1.200,50.",
      "You owe Ridgeway A$1,20.",
      "Call Ridgeway on 1300 123 456 about the A$1,200.",
    ]) {
      expect(holds(text)).toBe(false);
    }
  });

  it("says what a read writes, in any form of its normal form, and leaves dates, ids and counts be", () => {
    for (const text of [
      "The Ridgeway invoice INV-4500 of A$1,200 is still open.",
      "The Ridgeway invoice is AUD 1,200, due 12 December.",
      "The Ridgeway invoice is A$1,200.00.",
      "Ridgeway wrote at 11:55 pm.",
    ]) {
      expect(holds(text)).toBe(true);
    }
  });

  it("holds only the form: a time the mail writes as when it was sent passes here, and what it is goes to the decision layer", () => {
    // "Sent 11:55 PM" is the same clock time as "23:55"; whether the mail states it as when Tom is
    // free is no question of form (`figuresReadAsClaimed`, OWN90).
    expect(holds("Tom is free from 23:55.")).toBe(true);
    // A weekday is read whole as a date since sb-fix-2, so one no read writes is cut here.
    expect(holds("Tom is free from 23:55 on Sunday.")).toBe(false);
  });

  it("says a sum our code worked out again, kept as a read of ours, and never stands on a refusal's figure", () => {
    const worked: EvidenceItem = {
      id: "w1",
      kind: "execution",
      source: "work_out_rederived",
      text: 'Worked out again by our code, exactly: {"from":["mail","mail2"],"worked":"A$1,200 + A$3,300 = A$4,500","result":"A$4,500"}',
    };
    // Its result is a source only of a claim that cites it (sb-fix-1, F2). A number in words
    // ("two invoices") is a figure nobody checked since sb-fix-2, so the claim says none.
    expect(
      doubtStatesWhatWasRead(
        {
          text: "Your invoices come to A$4,500.",
          evidence: ["mail", "w1"],
        },
        [mail, worked],
        request
      )
    ).toBe(true);
    expect(holds("Your invoices come to A$4,500.", [mail, worked])).toBe(false);
    const refused: EvidenceItem = {
      id: "r1",
      kind: "tool_result",
      source: workOutRefusedSource,
      text: `${workOutRefusedPrefix}"A$4,500"`,
    };
    expect(holds("You owe Ridgeway A$4,500.", [mail, refused])).toBe(false);
  });
});

describe("no class of token is exempt on their own records (sb-fix-1, F1)", () => {
  const holds = (claimText: string, read: string) =>
    doubtStatesWhatWasRead(
      claim(claimText),
      [{ id: "m1", kind: "connector", source: "records", text: read }],
      "what do I owe, and when is Tom free?"
    );

  it("cuts every figure no read writes, whatever the reader made of it: money it read as a count, a sign, a date, a time with no am or pm", () => {
    for (const [said, read] of [
      ["Tom's refund of 900€ arrived", "Refund of 300€ processed"],
      ["Your balance is A$-5,000", "Balance A$120"],
      ["You owe 4500 Rs to Asha", "Asha paid 200 Rs"],
      ["Invoice total €9.999.999", "Invoice total €1.234.567"],
      ["Growth was 40 pct", "Growth 4 pct"],
      [
        "Tom is free from 11.55 tonight.",
        "From Tom, sent Mon: let's catch up.",
      ],
      ["Tom is free from 23.55", "From Tom, sent Mon: let's catch up."],
      ["Tom can meet at 1730 hrs.", "From Tom, sent Mon: let's catch up."],
      ["Tom is free at 5 o'clock", "From Tom, sent Mon: let's catch up."],
      ["Tom is free at half past five", "From Tom, sent Mon: let's catch up."],
      ["Tom is free from seven pm", "From Tom, sent Mon: let's catch up."],
      ["Tom sent 3 invoices.", "From Tom: invoice attached."],
      ["The invoice is due 5 December.", "Invoice due 3 December."],
      ["Order #48214 shipped.", "Order #48213 shipped."],
    ] as const) {
      expect(holds(said, read)).toBe(false);
    }
  });

  it("passes what a read writes, a count, a date, an id and money in another form included", () => {
    for (const [said, read] of [
      ["Tom sent 3 invoices.", "Tom: here are the 3 invoices."],
      ["The invoice is due 3 December.", "Invoice due Dec 3."],
      ["Order #48213 shipped.", "Your order #48213 has shipped"],
      ["Refund of 300 euros arrived.", "Refund of 300€ processed"],
      ["Your balance is -A$300.", "Balance A$-300"],
    ] as const) {
      expect(holds(said, read)).toBe(true);
    }
  });
});

describe("a figure's source is a read or their request, never the worker's own words (sb-fix-1, F2)", () => {
  const mail: EvidenceItem = {
    id: "m1",
    kind: "connector",
    source: "records",
    text: "From Tom: invoice attached, due Friday.",
  };
  const note: EvidenceItem = {
    id: "f1",
    kind: "tool_result",
    source: "report_findings",
    text: `Items its reads showed: ${JSON.stringify([{ title: "Tom invoice", note: "A$4,800 owed for the year, free from 11:55 pm" }])}`,
  };
  const search: EvidenceItem = {
    id: "s1",
    kind: "search",
    source: "web_search",
    text: "Searched for: Tom invoice A$9,999 overdue\nNo results.",
  };
  const worked: EvidenceItem = {
    id: "w1",
    kind: "execution",
    source: "work_out",
    text: `Worked out by our code, exactly: ${JSON.stringify({
      operation: "sum",
      inputs: [
        { name: "a", is: "Tom's invoice", value: "A$40", from: "m2" },
        { name: "b", is: "Tom's other invoice", value: "A$60", from: "m3" },
      ],
      worked: "A$40 + A$60 = A$100",
      result: { value: "A$100", is: "what they owe Tom in total" },
    })}`,
  };

  it("never stands a figure on a findings note, a search's query, or a working's inputs", () => {
    for (const text of [
      "You owe Tom A$4,800 for the year.",
      "Tom is free from 11:55 pm.",
      "Tom's invoice of A$9,999 is overdue.",
      "Sarah's invoice is A$40, due Friday.",
    ]) {
      expect(
        doubtStatesWhatWasRead(
          { text, evidence: ["m1", "w1"] },
          [mail, note, search, worked],
          "what do I owe?"
        )
      ).toBe(false);
    }
  });

  it("stands a working's result on its record only for a claim that cites it", () => {
    expect(
      doubtStatesWhatWasRead(
        { text: "You owe Tom A$100 in total.", evidence: ["w1"] },
        [mail, worked],
        "what do I owe?"
      )
    ).toBe(true);
    expect(
      doubtStatesWhatWasRead(
        { text: "You owe Tom A$100 in total.", evidence: ["m1"] },
        [mail, worked],
        "what do I owe?"
      )
    ).toBe(false);
  });
});

describe("a clear no on a working binds for the job (sb-fix-1, F8)", () => {
  const notShown: EvidenceItem = {
    id: "r2",
    kind: "tool_result",
    source: workOutRefusedSource,
    text: `${workOutNotShownPrefix}${JSON.stringify({ result: "A$375", exact: "375/1", places: ["p1:A$15", "request:25"] })}`,
  };

  it("takes out a claim stating the result it would have come to, unless a read the claim cites writes it", () => {
    expect(
      statesARefusedFigure(claim("For 25 users Pro comes to A$375 a month."), [
        tally,
        notShown,
      ])
    ).toBe(true);
    const invoice: EvidenceItem = {
      id: "inv",
      kind: "page",
      source: "web_fetch",
      text: "Your plan: A$375 a month.",
    };
    expect(
      statesARefusedFigure(
        { text: "Your plan is A$375 a month.", evidence: ["inv"] },
        [invoice, notShown]
      )
    ).toBe(false);
  });
});
