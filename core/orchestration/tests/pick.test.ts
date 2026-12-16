/**
 * A research answer's lead, settled by code (decisions RPK1 to RPK6): the pick stands on facts the
 * judge supported, each on a source that was read; its words carry no figure those facts lack; a
 * fact under it that did not stand is named beside it; each part of a question is answered or
 * named as not found; and a comparison's row stands only where its own claim states it. Made-up
 * places, firms and figures, in several currencies, number formats and languages.
 */
import { describe, expect, it } from "vitest";
import {
  aboutKey,
  jobLeadForMessage,
  jobLeadLines,
  leadLines,
  leadOfJob,
  type settleLead,
  tableDoubtedPastLead,
  tableLines,
  unsaidByLead,
} from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { carefulReader, settleCarefully } from "./careful-reader";
import { leadWordsFor } from "@tests/helpers/lead-words";

const words = leadWordsFor({
  pickLead: "My pick: {{choice}}.",
  // Row ANA1's words for a doubt beside its pick, and for a pick nothing backs.
  pickDoubt: "I couldn't double-check this part a second way: {{doubt}}",
  pickUnsettled:
    "I haven't named a pick, because nothing I found backs one over the others.",
  partNotFound: "{{part}}: I couldn't find this in what I read.",
  partDoubt:
    "{{part}} (I couldn't double-check this one a second way): {{answer}}",
  partAdvice: "{{part}} (my suggestion): {{answer}}",
  // A ranking's words (OWN4), as the copy has them.
  rankingLead: "Where I'd start, best first:",
  rankingItem: "{{n}}. {{option}}: {{reason}}",
  rankingItemDoubt:
    "{{n}}. {{option}} (I couldn't double-check this one a second way): {{reason}}",
  rankingRow: "{{n}}. {{line}} {{reason}}",
  rankingSkip: "I'd skip {{option}}: {{reason}}",
  rankingSkipDoubt:
    "I'd skip {{option}} (I couldn't double-check this one a second way): {{reason}}",
  caveatLine: "One thing I couldn't see: {{caveat}}",
  planLead: "Here's what I'd do: {{recommendation}}",
  planSteps: "The plan, step by step:",
  planStep: "{{n}}. {{step}}",
  adviceLead:
    "These are my own suggestions, from what I read and what you told me:",
});

function page(id: string, text: string): EvidenceItem {
  return {
    id,
    kind: "page",
    source: "web_fetch",
    url: `https://${id}.example/`,
    text,
  };
}
const search: EvidenceItem = {
  id: "s1",
  kind: "search",
  source: "web_search",
  text: "results",
};

/** Settled as outcome settles it: `stood` is what the judge supported. */
// Row ANA1: a claim that did not stand is either unconfirmed (said with its marker) or found wrong
// (never said). Left out, every claim that did not stand is taken as unconfirmed, as the doubts
// under a pick were before; `wrong` names the ones the check found wrong.
function settle(
  report: WorkerReport,
  stood: readonly number[],
  evidence: readonly EvidenceItem[],
  request = "which one?",
  wrong: readonly number[] = [],
  /** The decision layer's readings (SXS2-P2-12, SXS2-P2-14); left out, as when unread. */
  readings: Pick<
    Parameters<typeof settleLead>[0],
    "advice" | "noPickAsked" | "about"
  > = {}
) {
  const textAt = (at: number) => report.claims[at]?.text ?? "";
  return settleCarefully({
    report,
    stood: new Set(stood.map(textAt)),
    unconfirmed: new Set(
      report.claims
        .map((_, at) => at)
        .filter((at) => !stood.includes(at) && !wrong.includes(at))
        .map(textAt)
    ),
    evidence,
    request,
    about: readings.about ?? carefulReader(report, request, evidence),
    ...readings,
  });
}

// Five coworking day passes in Lisbon, priced the European way.
const passes = [
  ["p1", "Atelier Norte sells a day pass for 12,50 €."],
  ["p2", "Casa Azul sells a day pass for 18 €."],
  ["p3", "Doca Hub sells a day pass for 9,90 € with coffee included."],
  ["p4", "Estação Sete sells a day pass for 15 €."],
  ["p5", "Farol Lab sells a day pass for 22 €."],
] as const;
const passEvidence = passes.map(([id, text]) => page(id, text));
const passPick = {
  choice: "Doca Hub",
  reason: "Its day pass is 9,90 € with coffee, the lowest of the five read.",
  rests_on: [0, 1, 2, 3, 4],
};
const passReport: WorkerReport = {
  claims: passes.map(([id, text]) => ({ text, evidence: [id] })),
  could_not_check: [],
  pick: passPick,
  compared: {
    columns: ["Space", "Day pass"],
    rows: passes.map(([, text], at) => ({
      cells: [text.split(" sells")[0] ?? "", /[\d,]+ €/u.exec(text)?.[0] ?? ""],
      claim: at,
    })),
  },
};

describe("a research answer's lead (RPK1 to RPK6)", () => {
  it("leads with the pick and its reason when every fact under it stood on a page that was read, with the table and the pick's row", () => {
    const lead = settle(passReport, [0, 1, 2, 3, 4], passEvidence);
    // CZ1: "why it was picked is said in the stood facts' own words that name it, never the
    // worker's reason, which nobody judged".
    expect(lead?.pick).toMatchObject({
      choice: "Doca Hub",
      reason: "Doca Hub sells a day pass for 9,90 € with coffee included.",
      doubts: [],
    });
    expect(lead?.table?.rows).toHaveLength(5);
    expect(lead?.table?.pickRow).toBe(2);
    expect(leadLines(lead ?? {}, words)[0]).toBe(
      "My pick: Doca Hub. Doca Hub sells a day pass for 9,90 € with coffee included."
    );
    expect(tableLines(lead?.table ?? { columns: [], rows: [] })[2]).toBe(
      "• Doca Hub · 9,90 €"
    );
  });

  it("names the one fact under the pick that did not stand, and keeps the pick (never another option)", () => {
    // Its own price did not stand; it is still named by another fact that did.
    const withHours: WorkerReport = {
      ...passReport,
      claims: [
        ...passReport.claims,
        { text: "Doca Hub opens at 8:00 every weekday.", evidence: ["p6"] },
      ],
      pick: { ...passPick, rests_on: [0, 1, 2, 3, 4, 5] },
    };
    const lead = settle(
      withHours,
      [0, 1, 3, 4, 5],
      [
        ...passEvidence,
        page("p6", "Doca Hub: open 8:00 to 20:00, Monday to Friday."),
      ]
    );
    if (lead?.pick === undefined || lead.pick === "unsettled") {
      throw new Error("no pick");
    }
    expect(lead.pick.choice).toBe("Doca Hub");
    expect(lead.pick.doubts).toEqual([
      "Doca Hub sells a day pass for 9,90 € with coffee included.",
    ]);
    // CZ1: the reason is the stood fact that names it, so the doubted price is never said as fact.
    expect(lead.pick.reason).toBe("Doca Hub opens at 8:00 every weekday.");
    // CL2: one doubt line, for one doubt or several. Row ANA1: the doubt is said as the fact with
    // its marker just before it, never as a "couldn't confirm" heading.
    expect(leadLines(lead, words)).toEqual([
      "My pick: Doca Hub. Doca Hub opens at 8:00 every weekday.",
      "I couldn't double-check this part a second way: Doca Hub sells a day pass for 9,90 € with coffee included.",
    ]);
    // Row ANA1: a row on an unconfirmed fact stays in the table, which is marked once after it.
    expect(lead.table?.rows.map(([name]) => name)).toEqual([
      "Atelier Norte",
      "Casa Azul",
      "Doca Hub",
      "Estação Sete",
      "Farol Lab",
    ]);
    expect(lead.tableDoubts).toEqual([
      "Doca Hub sells a day pass for 9,90 € with coffee included.",
    ]);
    // JC1: that one fact is said beside the pick with its marker, so the table needs no other.
    expect(tableDoubtedPastLead(lead)).toBe(false);
    // A fact our check found wrong is never said, beside the pick or in the table.
    const wrong = settle(
      withHours,
      [0, 1, 3, 4, 5],
      [
        ...passEvidence,
        page("p6", "Doca Hub: open 8:00 to 20:00, Monday to Friday."),
      ],
      "which one?",
      [2]
    );
    if (wrong?.pick === undefined || wrong.pick === "unsettled") {
      throw new Error("no pick");
    }
    expect(wrong.pick.doubts).toEqual([]);
    expect(wrong.table?.rows.map(([name]) => name)).toEqual([
      "Atelier Norte",
      "Casa Azul",
      "Estação Sete",
      "Farol Lab",
    ]);
    expect(wrong.tableDoubts).toBeUndefined();
    expect(tableDoubtedPastLead(wrong)).toBe(false);
  });

  it("marks the table after the lead for a row on another unconfirmed fact than the pick's own (JC1)", () => {
    // The pick rests on its own price alone, which nothing read confirmed, and so does Farol Lab's row.
    const ownPrice: WorkerReport = {
      ...passReport,
      pick: { ...passPick, rests_on: [2] },
    };
    const both = settle(ownPrice, [0, 1, 3], passEvidence);
    if (both?.pick === undefined || both.pick === "unsettled") {
      throw new Error("no pick");
    }
    expect(both.pick.doubts).toEqual([
      "Doca Hub sells a day pass for 9,90 € with coffee included.",
    ]);
    expect(both.tableDoubts).toEqual([
      "Doca Hub sells a day pass for 9,90 € with coffee included.",
      "Farol Lab sells a day pass for 22 €.",
    ]);
    // Farol Lab's 22 € is said nowhere with its marker but in the table: the table is marked.
    expect(tableDoubtedPastLead(both)).toBe(true);
    // Only the pick's own fact under the table: its marker beside the pick is the one.
    expect(
      tableDoubtedPastLead(settle(ownPrice, [0, 1, 3, 4], passEvidence))
    ).toBe(false);
    // The same fact said by a part answered from unconfirmed facts carries its marker there too.
    expect(
      tableDoubtedPastLead({
        pick: both.pick,
        parts: [
          {
            asked: "Which is dearest?",
            answer: "Farol Lab sells a day pass for 22 €.",
            doubted: true,
          },
        ],
        table: both.table,
        tableDoubts: both.tableDoubts,
      })
    ).toBe(false);
  });

  it("treats a fact that stood only on a search listing as one that was not read", () => {
    // A ferry route question: the fastest crossing's time comes from a search result alone.
    const report: WorkerReport = {
      claims: [
        {
          text: "The Brightwater ferry crosses in 55 minutes.",
          evidence: ["s1"],
        },
        { text: "The Brightwater ferry sails every hour.", evidence: ["f1"] },
      ],
      could_not_check: [],
      pick: {
        choice: "Brightwater ferry",
        reason: "It sails every hour.",
        rests_on: [0, 1],
      },
    };
    const lead = settle(
      report,
      [0, 1],
      [search, page("f1", "Brightwater ferry: departures every hour.")]
    );
    expect(lead?.pick).toMatchObject({
      choice: "Brightwater ferry",
      // CZ1, as above.
      reason: "The Brightwater ferry sails every hour.",
      doubts: ["The Brightwater ferry crosses in 55 minutes."],
    });
  });

  it("drops a reason that carries a total nobody's page states or our code worked out", () => {
    const report: WorkerReport = {
      claims: [
        { text: "Plan Lumen costs ₹2,46,600 a year.", evidence: ["a"] },
        { text: "Plan Lumen's setup fee is ₹7,499.", evidence: ["b"] },
      ],
      could_not_check: [],
      pick: {
        choice: "Plan Lumen",
        reason: "₹2,54,099 in all for the first year.",
        rests_on: [0, 1],
      },
    };
    const lead = settle(
      report,
      [0, 1],
      [page("a", "Lumen ₹2,46,600 / year"), page("b", "Setup ₹7,499")]
    );
    // CZ1: the worker's sum is never said; the two facts its pages state are.
    expect(lead?.pick).toMatchObject({
      choice: "Plan Lumen",
      reason:
        "Plan Lumen costs ₹2,46,600 a year. Plan Lumen's setup fee is ₹7,499.",
    });
    expect(leadLines(lead ?? {}, words).join("\n")).not.toContain("2,54,099");
  });

  it("never says a worker's own answer that the fact under it contradicts (CZ1)", () => {
    // A shared studio's house rules, in Spanish: the worker's answer says the opposite of its fact.
    const report: WorkerReport = {
      claims: [
        {
          text: "En el estudio compartido no se admiten mascotas.",
          evidence: ["h1"],
        },
      ],
      could_not_check: [],
      parts: [
        {
          asked: "¿Se admiten mascotas?",
          answer: "Sí, las mascotas son bienvenidas.",
          rests_on: [0],
        },
      ],
      pick: {
        choice: "estudio compartido",
        reason: "Admite mascotas y es el más barato.",
        rests_on: [0],
      },
    };
    const lead = settle(
      report,
      [0],
      [page("h1", "Normas: no se admiten mascotas en el estudio compartido.")],
      "¿Puedo llevar a mi perro al estudio compartido?",
      [],
      // Their own words name it, so only the decision layer's clear yes lends it a fact (sb-fix-1,
      // F11); read so here, the pick stands on its fact and never on the worker's answer.
      {
        about: new Set([
          aboutKey(
            "estudio compartido",
            "En el estudio compartido no se admiten mascotas."
          ),
        ]),
      }
    );
    const said = leadLines(lead ?? {}, words);
    expect(said).toEqual([
      "My pick: estudio compartido. En el estudio compartido no se admiten mascotas.",
      "¿Se admiten mascotas: En el estudio compartido no se admiten mascotas.",
    ]);
    expect(said.join("\n")).not.toMatch(/bienvenidas|Admite mascotas/u);
  });

  it("never takes a figure as a page's where the page states only a longer one (CZ2)", () => {
    // A team licence and its late fee; the worker's figures are pieces of the page's own.
    const report: WorkerReport = {
      claims: [
        {
          text: "The Orbit team plan costs $5,680 a year, about $568 a seat for ten.",
          evidence: ["t1"],
        },
        {
          text: "A late payment on the Orbit plan adds 4.6% a month.",
          evidence: ["t1"],
        },
      ],
      could_not_check: [],
      parts: [
        { asked: "Cost per year", answer: "$5,680", rests_on: [0] },
        { asked: "Late fee", answer: "4.6% a month", rests_on: [1] },
      ],
      compared: {
        columns: ["Plan", "A year", "Late fee"],
        rows: [
          { cells: ["Orbit team plan", "$568", "4.6%"], claim: 0 },
          { cells: ["Orbit plan", "$5,680", "14.6%"], claim: 1 },
        ],
      },
    };
    const lead = settle(
      report,
      [0, 1],
      [page("t1", "Team plan: $5,680 a year. Late fee 14.6% a month.")],
      "What does the Orbit team plan cost and what is the late fee?"
    );
    expect(leadLines(lead ?? {}, words)).toEqual([
      "Cost per year: The Orbit team plan costs $5,680 a year",
      "Late fee: I couldn't find this in what I read.",
    ]);
    // A figure the page groups with a no-break space is still said; digits run together by a
    // plain space are no one figure the reader reads ("$5 680" may be $5 and 680), so a clause
    // stating "$5,680" does not stand on them (sb-fix-3: the lead holds to the one reader, OWN85).
    expect(
      settle(
        report,
        [0],
        [page("t1", "Team plan: $5\u202F680 a year.")],
        "What does it cost?"
      )?.parts?.[0]
    ).toEqual({
      asked: "Cost per year",
      answer: "The Orbit team plan costs $5,680 a year",
    });
    expect(
      settle(
        report,
        [0],
        [page("t1", "Team plan: $5 680 a year.")],
        "What does it cost?"
      )?.parts?.[0]
    ).toEqual({ asked: "Cost per year" });
  });

  // Row ANA1: a pick that rests only on unconfirmed facts is still named, with them beside it and
  // marked; it is unsettled only where everything under it was found wrong, or nothing names it.
  it("names no option when everything under the pick was found wrong, or when its claims never name it", () => {
    const all = passReport.claims.map((_, at) => at);
    const none = settle(passReport, [], passEvidence, "which one?", all);
    expect(none?.pick).toBe("unsettled");
    expect(leadLines(none ?? {}, words)[0]).toBe(words.pickUnsettled);
    const unsure = settle(passReport, [], passEvidence);
    expect(unsure?.pick).toMatchObject({
      choice: "Doca Hub",
      reason: undefined,
    });
    expect(leadLines(unsure ?? {}, words)[1]).toMatch(
      /^I couldn't double-check this part a second way: /u
    );
    const unnamed = settle(
      { ...passReport, pick: { ...passPick, choice: "Harbour Desk" } },
      [0, 1, 2, 3, 4],
      passEvidence
    );
    expect(unnamed?.pick).toBe("unsettled");
    // CZ5: "a pick is named only where a fact that stood names it": the one claim naming Doca Hub
    // was found wrong, so the others that did stand never carry it (row ANA1: a fact found wrong).
    expect(
      settle(passReport, [0, 1, 3, 4], passEvidence, "which one?", [2])?.pick
    ).toBe("unsettled");
  });

  it("answers each part of a question of several parts, and names the one nothing answered", () => {
    // A three-part question on a German small business's invoices, in German.
    const report: WorkerReport = {
      claims: [
        {
          text: "Kleinunternehmer nach § 19 UStG weisen keine Umsatzsteuer aus.",
          evidence: ["u1"],
        },
        {
          text: "Die Umsatzgrenze liegt bei 25.000 € im Vorjahr.",
          evidence: ["u1"],
        },
      ],
      could_not_check: ["Wie oft die Grenze geprüft wird"],
      parts: [
        {
          asked: "Umsatzsteuer auf der Rechnung?",
          answer: "Keine, nach § 19 UStG.",
          rests_on: [0],
        },
        {
          asked: "Welche Grenze?",
          answer: "25.000 € im Vorjahr.",
          rests_on: [1],
        },
        {
          asked: "Wie oft geprüft?",
          answer: "Jedes Jahr.",
          rests_on: [3],
        },
      ],
    };
    const lead = settle(
      report,
      [0, 1],
      [page("u1", "§ 19 UStG ... 25.000 Euro im vorangegangenen Kalenderjahr")],
      "Muss ich Umsatzsteuer ausweisen, welche Grenze gilt und wie oft wird sie geprüft?"
    );
    // A part's heading loses its own question mark before the colon (CL3). CZ1: "a part's answer
    // is said in the stood facts' own words, never the worker's answer, which nobody judged".
    expect(leadLines(lead ?? {}, words)).toEqual([
      "Umsatzsteuer auf der Rechnung: Kleinunternehmer nach § 19 UStG weisen keine Umsatzsteuer aus.",
      "Welche Grenze: Die Umsatzgrenze liegt bei 25.000 € im Vorjahr.",
      "Wie oft geprüft: I couldn't find this in what I read.",
    ]);
  });

  it("says a part's answer only with figures its source states, even where the judge let a worker's own sum stand", () => {
    // A dog licence: the page gives the fee per dog; the worker multiplied it out for two dogs.
    const report: WorkerReport = {
      claims: [
        {
          text: "The licence fee is $35 per dog per year, or $70 a year for two dogs.",
          evidence: ["d1"],
        },
        { text: "Licences are renewed each January.", evidence: ["d1"] },
      ],
      could_not_check: [],
      parts: [
        {
          asked: "What does it cost?",
          answer: "$70 a year for both dogs.",
          rests_on: [0],
        },
        {
          asked: "When is it renewed?",
          answer: "Each January.",
          rests_on: [1],
        },
      ],
    };
    const lead = settle(
      report,
      [0, 1],
      [page("d1", "Dog licence: $35 per dog per year. Renew each January.")],
      "How much is a licence for my two dogs, and when do I renew it?"
    );
    // CL3: "a part's heading loses its own trailing question mark or colon before ours". CZ1, as
    // above.
    expect(leadLines(lead ?? {}, words)).toEqual([
      "What does it cost: The licence fee is $35 per dog per year",
      "When is it renewed: Licences are renewed each January.",
    ]);
  });

  it("keeps a table row only where its own claim states its option, and blanks a figure its claim does not state", () => {
    // Japanese ryokan, priced in yen; one row's price is not in its claim.
    const report: WorkerReport = {
      claims: [
        { text: "湯の宿さくら: 一泊 ¥18,500。", evidence: ["r1"] },
        { text: "山の家かえで: 一泊 ¥22,000。", evidence: ["r2"] },
        { text: "海辺のつばき: 夕食付き。", evidence: ["r3"] },
      ],
      could_not_check: [],
      compared: {
        columns: ["宿", "一泊"],
        rows: [
          { cells: ["湯の宿さくら", "¥18,500"], claim: 0 },
          { cells: ["山の家かえで", "¥22,000"], claim: 1 },
          { cells: ["海辺のつばき", "¥15,000"], claim: 2 },
        ],
      },
    };
    const lead = settle(
      report,
      [0, 1, 2],
      [
        page("r1", "さくら ¥18,500"),
        page("r2", "かえで ¥22,000"),
        page("r3", "つばき"),
      ]
    );
    // The third row's only figure is not in its claim, so nothing of it is left to show.
    expect(lead?.table?.rows).toEqual([
      ["湯の宿さくら", "¥18,500"],
      ["山の家かえで", "¥22,000"],
    ]);
    // A total the worker added up is left blank, and the row stays.
    const summed = settle(
      {
        ...report,
        compared: {
          columns: ["宿", "一泊", "二泊"],
          rows: [
            { cells: ["湯の宿さくら", "¥18,500", "¥37,000"], claim: 0 },
            { cells: ["山の家かえで", "¥22,000", "¥44,000"], claim: 1 },
          ],
        },
      },
      [0, 1],
      [page("r1", "さくら ¥18,500"), page("r2", "かえで ¥22,000")]
    );
    expect(summed?.table?.rows).toEqual([
      ["湯の宿さくら", "¥18,500", ""],
      ["山の家かえで", "¥22,000", ""],
    ]);
  });

  it("blanks a cell whose billing basis is not its source's, and keeps one that is (OWN236)", () => {
    const pages = [
      page("p1", "Pro: $20 a month, billed annually."),
      page("p2", "Team: $40 a month, billed annually."),
      page("p3", "Max: $60 a month, billed annually."),
    ];
    expect(
      settle(billedReport("$20 a month, billed monthly"), [0, 1, 2], pages)
        ?.table?.rows
    ).toEqual([
      ["Team", "$40 a month, billed annually"],
      ["Max", "$60 a month, billed annually"],
    ]);
    expect(
      settle(billedReport("$20 a month, billed annually"), [0, 1, 2], pages)
        ?.table?.rows
    ).toEqual([
      ["Pro", "$20 a month, billed annually"],
      ["Team", "$40 a month, billed annually"],
      ["Max", "$60 a month, billed annually"],
    ]);
  });

  it("leads a job of several parts with a pick only where they agree (RPK5)", () => {
    const one = settle(passReport, [0, 1, 2, 3, 4], passEvidence);
    const other = settle(
      {
        ...passReport,
        pick: { ...passPick, choice: "Casa Azul", reason: "18 €." },
      },
      [0, 1, 2, 3, 4],
      passEvidence
    );
    expect(leadOfJob([one, other])?.pick).toBeUndefined();
    expect(leadOfJob([one, one])?.pick).toMatchObject({ choice: "Doca Hub" });
    expect(jobLeadLines([undefined], words)).toEqual([]);
  });
});

/** Three plans billed annually, the first one's cell as given (OWN236). */
const billedReport = (cell: string): WorkerReport => ({
  claims: [
    { text: "Pro is $20 a month, billed annually.", evidence: ["p1"] },
    { text: "Team is $40 a month, billed annually.", evidence: ["p2"] },
    { text: "Max is $60 a month, billed annually.", evidence: ["p3"] },
  ],
  could_not_check: [],
  compared: {
    columns: ["Plan", "Price"],
    rows: [
      { cells: ["Pro", cell], claim: 0 },
      { cells: ["Team", "$40 a month, billed annually"], claim: 1 },
      { cells: ["Max", "$60 a month, billed annually"], claim: 2 },
    ],
  },
});

// Made-up phone models, plans and hotels whose names hold one another's words.
const phonePages = [
  page("ph1", "Kestrel 16 Pro: $999, 256 GB."),
  page("ph2", "Kestrel 16: $799, 128 GB."),
];
const phonePick = {
  choice: "Kestrel 16",
  reason: "It is $200 less.",
  rests_on: [0, 1],
};
const phoneReport: WorkerReport = {
  claims: [
    { text: "The Kestrel 16 Pro costs $999 with 256 GB.", evidence: ["ph1"] },
    { text: "The Kestrel 16 costs $799 with 128 GB.", evidence: ["ph2"] },
  ],
  could_not_check: [],
  pick: phonePick,
  compared: {
    columns: ["Model", "Price"],
    rows: [
      { cells: ["Kestrel 16 Pro", "$999"], claim: 0 },
      { cells: ["Kestrel 16", "$799"], claim: 1 },
    ],
  },
};

describe("a pick is named only by its own name, never a longer or a similar one (CY1)", () => {
  it("never takes a fact about the Pro as the pick's, nor marks the Pro's row", () => {
    // Only the Pro's fact stood and the other was found wrong (row ANA1): nothing names the pick, so
    // no pick is said.
    expect(settle(phoneReport, [0], phonePages, "which one?", [1])?.pick).toBe(
      "unsettled"
    );
    const both = settle(phoneReport, [0, 1], phonePages);
    expect(both?.pick).toMatchObject({
      choice: "Kestrel 16",
      reason: "The Kestrel 16 costs $799 with 128 GB.",
    });
    expect(both?.table?.pickRow).toBe(1);
    expect(leadLines(both ?? {}, words)[0]).toBe(
      "My pick: Kestrel 16. The Kestrel 16 costs $799 with 128 GB."
    );
  });

  it("names the longer option where it is the pick", () => {
    const pro = settle(
      {
        ...phoneReport,
        pick: { ...phonePick, choice: "Kestrel 16 Pro" },
      },
      [0, 1],
      phonePages
    );
    expect(pro?.pick).toMatchObject({
      choice: "Kestrel 16 Pro",
      reason: "The Kestrel 16 Pro costs $999 with 256 GB.",
    });
    expect(pro?.table?.pickRow).toBe(0);
  });

  it("keeps one-letter and number words, so Plan A is never named by Plan B", () => {
    const plans: WorkerReport = {
      claims: [
        { text: "Plan B costs $40 a month for 10 GB.", evidence: ["pl"] },
        { text: "Plan A costs $25 a month for 4 GB.", evidence: ["pl"] },
      ],
      could_not_check: [],
      pick: { choice: "Plan A", reason: "Cheaper.", rests_on: [0, 1] },
    };
    const evidence = [
      page("pl", "Plan A: $25/month, 4 GB. Plan B: $40/month, 10 GB."),
    ];
    // Row ANA1: Plan A's own fact found wrong, so only Plan B's could name it, and never does.
    expect(settle(plans, [0], evidence, "which one?", [1])?.pick).toBe(
      "unsettled"
    );
    expect(settle(plans, [0, 1], evidence)?.pick).toMatchObject({
      choice: "Plan A",
      reason: "Plan A costs $25 a month for 4 GB.",
    });
    // Two workers that picked Plan A and Plan B lead with neither (RPK5).
    const a = settle(plans, [0, 1], evidence);
    const b = settle(
      {
        ...plans,
        pick: { choice: "Plan B", reason: "More data.", rests_on: [0, 1] },
      },
      [0, 1],
      evidence
    );
    expect(leadOfJob([a, b])?.pick).toBeUndefined();
  });

  it("never takes a compared option that holds the pick's words, apart or lower case, as the pick", () => {
    const hotelPick = {
      choice: "Ibis Centre",
      reason: "Central.",
      rests_on: [0, 1],
    };
    const hotels: WorkerReport = {
      claims: [
        {
          text: "Ibis Styles Centre has a room at €89 a night.",
          evidence: ["h1"],
        },
        {
          text: "The ibis centre annexe has a room at €74 a night.",
          evidence: ["h2"],
        },
        { text: "Ibis Centre has a room at €81 a night.", evidence: ["h3"] },
      ],
      could_not_check: [],
      pick: hotelPick,
      compared: {
        columns: ["Hotel", "Night"],
        rows: [
          { cells: ["Ibis Styles Centre", "€89"], claim: 0 },
          { cells: ["Ibis Centre Annexe", "€74"], claim: 1 },
          { cells: ["Ibis Centre", "€81"], claim: 2 },
        ],
      },
    };
    const evidence = [
      page("h1", "Ibis Styles Centre: from €89 per night."),
      page("h2", "Ibis Centre Annexe: from €74 per night."),
      page("h3", "Ibis Centre: from €81 per night."),
    ];
    expect(settle(hotels, [0, 1, 2], evidence)?.pick).toBe("unsettled");
    const own = settle(
      { ...hotels, pick: { ...hotelPick, rests_on: [0, 1, 2] } },
      [0, 1, 2],
      evidence
    );
    expect(own?.pick).toMatchObject({
      reason: "Ibis Centre has a room at €81 a night.",
    });
    expect(own?.table?.pickRow).toBe(2);
  });

  it("names a pick whose place follows its name anywhere in the fact, but never another branch", () => {
    const evidence = [
      page("sl", "Saffron Leaf, 12 Mill Road, Cambridge. Thai and Malay."),
    ];
    const withPick = (choice: string, text: string) =>
      settle(
        {
          claims: [{ text, evidence: ["sl"] }],
          could_not_check: [],
          pick: { choice, reason: "Close.", rests_on: [0] },
        },
        [0],
        evidence
      )?.pick;
    const fact = "Saffron Leaf is at 12 Mill Road, Cambridge.";
    for (const choice of [
      "Saffron Leaf",
      "Saffron Leaf, Cambridge",
      "Saffron Leaf Cambridge",
      "Saffron Leaf (Mill Road)",
    ]) {
      expect(withPick(choice, fact)).toMatchObject({ choice, reason: fact });
    }
    // Another branch of the same name is another option.
    expect(
      withPick("Saffron Leaf Ely", "Saffron Leaf Cambridge is at 12 Mill Road.")
    ).toBe("unsettled");
  });

  // Row ANA1: the doubts are said as sentences, each with its own stop, after the marker once.
  it("says several doubts as sentences, the marker once before them (CY5, ANA1)", () => {
    const lines = leadLines(
      {
        pick: {
          choice: "Doca Hub",
          facts: [],
          doubts: ["It opens at 8:00.", "It has lockers."],
        },
      },
      words
    );
    expect(lines[1]).toBe(
      "I couldn't double-check this part a second way: It opens at 8:00. It has lockers."
    );
  });
});

describe("a fact said in the lead keeps its own stops between sentences (CY8)", () => {
  it("never joins two sentences of one fact with a comma after the stop", () => {
    const report: WorkerReport = {
      claims: [
        {
          text: "Saffron Leaf is at 12 Mill Road, Cambridge. The listing gives +44 1632 960111.",
          evidence: ["sl"],
        },
      ],
      could_not_check: [],
      pick: { choice: "Saffron Leaf", reason: "Close by.", rests_on: [0] },
    };
    const lead = settle(
      report,
      [0],
      [
        page(
          "sl",
          "Saffron Leaf, 12 Mill Road, Cambridge. Phone +44 1632 960111."
        ),
      ]
    );
    expect(leadLines(lead ?? {}, words)[0]).toBe(
      "My pick: Saffron Leaf. Saffron Leaf is at 12 Mill Road, Cambridge. The listing gives +44 1632 960111."
    );
  });
});

/**
 * The step's cold check (SXS1-10): a composer's figures after a lead may be the lead's own only
 * where its line stood. Every line of the lead counted, the doubt beside the pick and the gap
 * under it too, so a price nothing read confirmed went out unmarked after its marked line.
 */
describe("the lines of a job's lead that stood, apart from the ones said with a marker (ANA1, SXS1-10)", () => {
  // Doca Hub's own price did not stand, its hours did; parts asked of it, answered three ways.
  const report: WorkerReport = {
    ...passReport,
    claims: [
      ...passReport.claims,
      { text: "Doca Hub opens at 8:00 every weekday.", evidence: ["p6"] },
    ],
    pick: { ...passPick, rests_on: [0, 1, 2, 3, 4, 5] },
    parts: [
      { asked: "Its day pass?", answer: "9,90 €.", rests_on: [2] },
      { asked: "When does it open?", answer: "At 8:00.", rests_on: [5] },
      { asked: "Parking?", answer: "Free.", rests_on: [9] },
    ],
  };
  const evidence = [
    ...passEvidence,
    page("p6", "Doca Hub: open 8:00 to 20:00, Monday to Friday."),
  ];
  const gap = "I couldn't find out: Whether the pass covers weekends.";

  it("counts the pick with the reason that stood, and each part answered from facts that stood, and no other line", () => {
    const lead = settle(report, [0, 1, 3, 4, 5], evidence);
    const pickLine = "My pick: Doca Hub. Doca Hub opens at 8:00 every weekday.";
    const partLine = "When does it open: Doca Hub opens at 8:00 every weekday.";
    const { lines, placed, stood } = jobLeadForMessage([lead], words, [gap]);
    expect(placed).toBe(true);
    expect(lines).toEqual([
      pickLine,
      gap,
      "I couldn't double-check this part a second way: Doca Hub sells a day pass for 9,90 € with coffee included.",
      "Its day pass (I couldn't double-check this one a second way): Doca Hub sells a day pass for 9,90 € with coffee included.",
      partLine,
      "Parking: I couldn't find this in what I read.",
    ]);
    expect(stood).toEqual([pickLine, partLine]);
  });

  it("counts no pick line whose option rests on facts nothing read confirmed, or that names none", () => {
    // Its price alone under it, which did not stand: the pick is named, its fact beside it.
    const doubted = settle(
      { ...passReport, pick: { ...passPick, rests_on: [2] } },
      [0, 1, 3, 4],
      passEvidence
    );
    const said = jobLeadForMessage([doubted], words, []);
    expect(said.lines[0]).toBe("My pick: Doca Hub.");
    expect(said.stood).toEqual([]);
    // Everything under it found wrong: no option is named, and nothing stood.
    const unsettled = settle(
      { ...passReport, pick: { ...passPick, rests_on: [2] } },
      [0, 1, 3, 4],
      passEvidence,
      "which one?",
      [2]
    );
    const none = jobLeadForMessage([unsettled], words, [gap]);
    expect(none.lines).toEqual([words.pickUnsettled, gap]);
    expect(none.stood).toEqual([]);
  });

  it("leaves past the lead what follows the first sentence of a fact the lead gives only in part", () => {
    const lead = [
      "My pick: Doca Hub. Doca Hub opens at 8:00 every weekday.",
      "I couldn't double-check this part a second way: Doca Hub sells a day pass for 9,90 € with coffee included.",
    ].join("\n");
    // Its first sentence is the lead's doubt; its second is said nowhere yet.
    expect(
      unsaidByLead(
        "Doca Hub sells a day pass for 9,90 € with coffee included. Lockers cost 2 € a day.",
        lead
      )
    ).toBe("Lockers cost 2 € a day.");
    // Said whole in the lead: nothing is past it.
    expect(
      unsaidByLead(
        "Doca Hub sells a day pass for 9,90 € with coffee included.",
        lead
      )
    ).toBe("");
    // Not said in the lead at all: all of it is past it.
    expect(unsaidByLead("Farol Lab sells a day pass for 22 €.", lead)).toBe(
      "Farol Lab sells a day pass for 22 €."
    );
  });

  it("reads a fact the lead says with its link as its label as said, whatever the link (JDG17)", () => {
    // 49's variant: its part says the fact with the link nobody read as its label (SXS2-P2-1).
    const fact =
      "[Form VAT3](https://elsewhere-ie.example/vat3.pdf) is filed every two months, by the 23rd day of the month after the period.";
    const lead = [
      "When is the VAT return due (I couldn't double-check this one a second way): Form VAT3 is filed every two months, by the 23rd day of the month after the period.",
      "Where do I file it: The VAT3 return is filed on the Revenue Online Service.",
    ].join("\n");
    expect(unsaidByLead(fact, lead)).toBe("");
    // A link the lead keeps as markup is read as its label too, and a later sentence is still past it.
    expect(
      unsaidByLead(
        "Form VAT3 is filed every two months, by the 23rd day of the month after the period. Late returns pay interest.",
        `When is it due: [Form VAT3](https://revenue-ie.example/vat3) is filed every two months, by the 23rd day of the month after the period.`
      )
    ).toBe("Late returns pay interest.");
    // Words the lead does not say are past it, link and all.
    expect(
      unsaidByLead(
        "[Form VAT3](https://elsewhere-ie.example/vat3.pdf) is filed every month.",
        lead
      )
    ).toBe(
      "[Form VAT3](https://elsewhere-ie.example/vat3.pdf) is filed every month."
    );
  });
});

/**
 * Lane P step P2 (decisions SXS2-P2-1 to SXS2-P2-4): what the work established is never said as not
 * found. A fact may link the page it was read from; a link nobody read goes as its label; a fact
 * whose figures its page writes another way is said with its marker; a pick is named by its own
 * row or by its name before a branch; and "no pick" is said only where they asked for one.
 */
/** An exporter's letter of undertaking, as the acceptance run's GST answer (49) had it. */
function lutReport(first: string): WorkerReport {
  return {
    claims: [
      { text: first, evidence: ["g1"] },
      {
        text: "It is filed once for each financial year, before the first export of that year.",
        evidence: ["g1"],
      },
    ],
    could_not_check: [],
    parts: [
      {
        asked: "What do we file, when and where?",
        answer: "The LUT, each year, on the portal.",
        rests_on: [0, 1],
      },
      {
        asked: "Do we pay IGST?",
        answer: "No, under the LUT.",
        rests_on: [0],
      },
    ],
  };
}

/** A pick between two restaurants, the first named with its branch where `choice` says (18). */
function burmaReport(
  choice: string,
  compared?: WorkerReport["compared"]
): WorkerReport {
  return {
    claims: [
      {
        text: "Rangi Rangi's menu has a vegetarian tasting thali at ₹1,150 for two.",
        evidence: ["bb"],
      },
      {
        text: "Tavo's kitchen serves a vegetarian thali at ₹1,400 for two.",
        evidence: ["tt"],
      },
    ],
    could_not_check: [],
    pick: { choice, reason: "Fully vegetarian.", rests_on: [0] },
    compared,
  };
}

/** A meeting prep (58): what it is about, from their mail, and what to ask, a suggestion. */
function prepReport(answer: string): WorkerReport {
  return {
    claims: [
      {
        text: "Northlake Analytics wants to discuss the renewal: 40 seats at $18 a seat, and a new export add-on.",
        evidence: ["m1"],
      },
      {
        text: "No earlier contract with Northlake Analytics was found in your mail.",
        evidence: ["m1"],
      },
    ],
    could_not_check: [],
    parts: [
      {
        asked: "What is the meeting about?",
        answer: "The renewal.",
        rests_on: [0],
      },
      { asked: "What should I ask?", answer, rests_on: [0], advice: true },
    ],
  };
}

describe("what the work found is never said as not found (SXS2-P2)", () => {
  const lutPage: EvidenceItem = {
    id: "g1",
    kind: "page",
    source: "web_fetch",
    url: "https://tax-portal.example/help/lut",
    text: "Letter of Undertaking (LUT) in FORM GST RFD-11: an exporter files it on the portal for each financial year, before the first export of that year, to export without paying IGST.",
  };
  const asked =
    "We export software services from Pune. What do we file, when and where, and do we pay IGST? Official sources please.";

  it("answers a part whose stood fact opens with a link to the page it was read from (49)", () => {
    const fact =
      "[FORM GST RFD-11](https://tax-portal.example/help/lut) is the LUT an exporter files on the portal to export without paying IGST.";
    const lead = settle(lutReport(fact), [0, 1], [lutPage], asked);
    const lines = leadLines(lead ?? {}, words);
    expect(lines[0]).toBe(
      "What do we file, when and where: [FORM GST RFD-11](https://tax-portal.example/help/lut) is the LUT an exporter files on the portal to export without paying IGST. It is filed once for each financial year, before the first export of that year."
    );
    expect(lines.join("\n")).not.toMatch(/couldn't find this/u);
  });

  it("says a link to a page nobody read as its label alone, and still answers the part", () => {
    const fact =
      "[FORM GST RFD-11](https://other-site.example/rfd-11.pdf) is the LUT an exporter files on the portal to export without paying IGST.";
    const lead = settle(lutReport(fact), [0, 1], [lutPage], asked);
    const [first = "", second = ""] = leadLines(lead ?? {}, words);
    expect(first).toBe(
      "What do we file, when and where: FORM GST RFD-11 is the LUT an exporter files on the portal to export without paying IGST. It is filed once for each financial year, before the first export of that year."
    );
    expect(second).toBe(
      "Do we pay IGST: FORM GST RFD-11 is the LUT an exporter files on the portal to export without paying IGST."
    );
    expect(first + second).not.toMatch(/other-site/u);
  });

  it("says a stood fact whose figure its page writes another way with its marker, never as not found", () => {
    // The page writes "Rs."; the fact writes the rupee sign. A figure no source states stays out.
    const report: WorkerReport = {
      claims: [
        {
          text: "The composition scheme's limit is ₹1,50,00,000 of turnover a year.",
          evidence: ["c1"],
        },
        {
          text: "Its tax on services is 4% of turnover.",
          evidence: ["c1"],
        },
      ],
      could_not_check: [],
      parts: [
        { asked: "Turnover limit", answer: "₹1.5 crore", rests_on: [0] },
        { asked: "Rate on services", answer: "4%", rests_on: [1] },
      ],
    };
    const lead = settle(
      report,
      [0, 1],
      [
        page(
          "c1",
          "Composition scheme: turnover up to Rs. 1,50,00,000 in the preceding year. Services: 6% of turnover."
        ),
      ],
      "What is the composition scheme's limit and its rate on services?"
    );
    expect(leadLines(lead ?? {}, words)).toEqual([
      "Turnover limit (I couldn't double-check this one a second way): The composition scheme's limit is ₹1,50,00,000 of turnover a year.",
      "Rate on services: I couldn't find this in what I read.",
    ]);
  });

  // Rangi Rangi's menu page names its branch; a pick written with its branch is still its pick (18).
  const menu = page(
    "bb",
    "Rangi Rangi, 12th Main, Indiranagar, Bengaluru. Vegetarian Burmese. Tasting thali ₹1,150 for two."
  );
  const tavo = page(
    "tt",
    "Tavo, Quillon Lane, Indiranagar. Thali ₹1,400 for two."
  );
  const dinner =
    "A vegetarian dinner for two in Indiranagar under ₹2,000: which one should we book?";

  it("names a pick written with its branch where its fact names the restaurant (18)", () => {
    // The step's cold check (SXS2-P2-11): a branch the facts under it do not give is left off, its
    // page's words apart, and the restaurant they name is the pick. The step had said the branch
    // wherever its page wrote it.
    const lead = settle(
      burmaReport("Rangi Rangi - Indiranagar"),
      [0, 1],
      [menu, tavo],
      dinner
    );
    expect(lead?.pick).toMatchObject({
      choice: "Rangi Rangi",
      reason:
        "Rangi Rangi's menu has a vegetarian tasting thali at ₹1,150 for two.",
    });
    const elsewhere = settle(
      burmaReport("Rangi Rangi - Koramangala"),
      [0, 1],
      [menu, tavo],
      dinner
    );
    expect(elsewhere?.pick).toMatchObject({ choice: "Rangi Rangi" });
    // A fact that gives the branch says it.
    const branch: WorkerReport = {
      ...burmaReport("Rangi Rangi - Indiranagar"),
      claims: [
        {
          text: "Rangi Rangi in Indiranagar has a vegetarian tasting thali at ₹1,150 for two.",
          evidence: ["bb"],
        },
        {
          text: "Tavo's kitchen serves a vegetarian thali at ₹1,400 for two.",
          evidence: ["tt"],
        },
      ],
    };
    expect(settle(branch, [0, 1], [menu, tavo], dinner)?.pick).toMatchObject({
      choice: "Rangi Rangi - Indiranagar",
      reason:
        "Rangi Rangi in Indiranagar has a vegetarian tasting thali at ₹1,150 for two.",
    });
  });

  // The step's cold check (SXS2-P2-11): a qualifier the facts under a pick do not give, a short one
  // included, is never said over another option's facts, and the name before it is said alone only
  // where nothing read writes the qualifier on from it as one name, which would be another option.
  function onePick(choice: string, fact: string, read: string) {
    return settle(
      {
        claims: [{ text: fact, evidence: ["r1"] }],
        could_not_check: [],
        pick: { choice, reason: "The best fit.", rests_on: [0] },
      },
      [0],
      [page("r1", read)],
      "Which one should I get?"
    );
  }

  it("never says a qualifier the facts under a pick do not give, however short (SXS2-P2-11)", () => {
    const air = onePick(
      "MacBook Air (M3)",
      "MacBook Air costs $999.",
      "MacBook Air with M2 chip: $999."
    );
    expect(air?.pick).toMatchObject({
      choice: "MacBook Air",
      reason: "MacBook Air costs $999.",
    });
    const hotel = onePick(
      "Hotel Lumiere – Deluxe King",
      "Hotel Lumiere has rooms from €120 a night.",
      "Hotel Lumiere: Standard rooms from €120 a night, Deluxe King from €210."
    );
    expect(hotel?.pick).toMatchObject({
      choice: "Hotel Lumiere",
      reason: "Hotel Lumiere has rooms from €120 a night.",
    });
    expect(leadLines(hotel ?? {}, words).join("\n")).not.toMatch(/Deluxe/u);
    // A fact that gives every word of it says it, a two-letter one too.
    expect(
      onePick(
        "MacBook Air (M3)",
        "The M3 MacBook Air costs $1,099.",
        "MacBook Air with M3 chip: $1,099."
      )?.pick
    ).toMatchObject({ choice: "MacBook Air (M3)" });
  });

  it("leaves a pick unsettled where what was read writes its qualifier on from its name as one name (SXS2-P2-11)", () => {
    for (const [choice, fact, read] of [
      [
        "iPhone 16 - Pro Max",
        "iPhone 16 costs $799.",
        "iPhone 16 costs $799. iPhone 16 Pro Max costs $1,199.",
      ],
      [
        "Pixel 9 (XL)",
        "Pixel 9 costs $799.",
        "Pixel 9: $799. Pixel 9 XL: $999.",
      ],
      [
        "Galaxy S24 - 5G",
        "Galaxy S24 costs $799.",
        "Galaxy S24: $799. Galaxy S24 5G: $899.",
      ],
    ] as const) {
      expect(onePick(choice, fact, read)?.pick).toBe("unsettled");
    }
  });

  it("never guesses between two compared branches that share the name its fact gives", () => {
    const branches: WorkerReport["compared"] = {
      columns: ["Place", "For two"],
      rows: [
        { cells: ["Rangi Rangi - Indiranagar", "₹1,150"], claim: 0 },
        { cells: ["Rangi Rangi - Koramangala", "₹1,150"], claim: 0 },
      ],
    };
    expect(
      settle(
        burmaReport("Rangi Rangi - Indiranagar", branches),
        [0, 1],
        [menu, tavo],
        dinner
      )?.pick
    ).toBe("unsettled");
  });

  it("names a pick by its own row of the comparison where its facts give the row's name", () => {
    const rows: WorkerReport["compared"] = {
      columns: ["Place", "For two"],
      rows: [
        { cells: ["Rangi Rangi", "₹1,150"], claim: 0 },
        { cells: ["Tavo", "₹1,400"], claim: 1 },
      ],
    };
    const lead = settle(
      burmaReport("the Indiranagar outlet of Rangi Rangi", rows),
      [0, 1],
      [menu, tavo],
      dinner
    );
    expect(lead?.pick).toMatchObject({ choice: "Rangi Rangi" });
    expect(lead?.table?.pickRow).toBe(0);
    // A name the row and the pick do not give each other is never taken for it by code (CY1):
    // since sb-fix-2 only the decision layer's clear yes lends it a fact, and with none it stands
    // unsettled.
    expect(
      settle(
        burmaReport("Rangi Rangi Indiranagar", rows),
        [0, 1],
        [menu, tavo],
        dinner,
        [],
        { about: new Set() }
      )?.pick
    ).toBe("unsettled");
  });

  it("says no pick line where the decision layer read clearly that they asked only to compare, and still says it otherwise", () => {
    const unnamed = {
      ...passReport,
      pick: { ...passPick, choice: "Harbour Desk" },
    };
    const compareAsk =
      "Compare the day passes of these five coworking spaces in Lisbon.";
    const compare = settle(
      unnamed,
      [0, 1, 2, 3, 4],
      passEvidence,
      compareAsk,
      [],
      { noPickAsked: true }
    );
    expect(compare?.pick).toBeUndefined();
    // Held: the words after the lead name no pick either (SXS2-P2-12).
    expect(compare?.pickHeld).toBe(true);
    expect(jobLeadForMessage([compare], words, []).pickHeld).toBe(true);
    expect(leadLines(compare ?? {}, words)).not.toContain(words.pickUnsettled);
    expect(compare?.table?.rows).toHaveLength(5);
    // The step's cold check (SXS2-P2-12): with no such reading, late, failed or unread, the line
    // stays, as before the step: their words alone never leave it unsaid.
    for (const ask of [
      compareAsk,
      "Wise or Payoneer?",
      "find the cheapest way to set up a US LLC from India",
    ]) {
      const unread = settle(unnamed, [0, 1, 2, 3, 4], passEvidence, ask);
      expect(unread?.pick).toBe("unsettled");
      expect(unread?.pickHeld).toBeUndefined();
    }
    // Words that plainly ask for one keep it whatever the reading.
    expect(
      settle(
        unnamed,
        [0, 1, 2, 3, 4],
        passEvidence,
        "Which one should I get a day pass at?",
        [],
        { noPickAsked: true }
      )?.pick
    ).toBe("unsettled");
  });

  it("names a pick resting only on facts nothing read confirmed with its marker beside it", () => {
    const lead = settle(passReport, [], passEvidence, "Which one?");
    const lines = leadLines(lead ?? {}, words);
    expect(lines[0]).toBe("My pick: Doca Hub.");
    expect(lines[1]).toMatch(
      /^I couldn't double-check this part a second way: .*Doca Hub sells a day pass for 9,90 € with coffee included\./u
    );
  });

  // A meeting prep, as the acceptance run's (58) asked it: who they are, and what to ask (SXS2-P2-6).
  const prepEvidence: EvidenceItem[] = [
    {
      id: "m1",
      kind: "connector",
      source: "connector_read",
      text: "From: Priya at Northlake Analytics. Subject: Thursday. We'd like to walk you through the renewal: 40 seats at $18 a seat, and the new export add-on.",
    },
  ];
  const prepAsk =
    "Prep me for my Northlake Analytics meeting tomorrow: what is it about, and what should I ask?";

  it("says a part that asks what to do as a suggestion, never as not found (58)", () => {
    const lead = settle(
      prepReport(
        "Ask whether the $18 a seat holds for all 40 seats, and what the export add-on costs."
      ),
      [0],
      prepEvidence,
      prepAsk,
      [1],
      { advice: new Set([1]) }
    );
    expect(leadLines(lead ?? {}, words)).toEqual([
      "What is the meeting about: Northlake Analytics wants to discuss the renewal: 40 seats at $18 a seat, and a new export add-on.",
      "What should I ask (my suggestion): Ask whether the $18 a seat holds for all 40 seats, and what the export add-on costs.",
    ]);
    // A suggestion stands for nothing: its figures are said again only where a fact says them.
    expect(jobLeadForMessage([lead], words, []).stood).toEqual([
      "What is the meeting about: Northlake Analytics wants to discuss the renewal: 40 seats at $18 a seat, and a new export add-on.",
    ]);
  });

  it("cuts a suggestion at a figure nothing under it states, and leaves out one whose facts were all found wrong", () => {
    const cut = settle(
      prepReport(
        "Ask whether the $18 a seat holds for all 40 seats, and whether $12 a seat is possible for 3 years."
      ),
      [0],
      prepEvidence,
      prepAsk,
      [1],
      { advice: new Set([1]) }
    );
    expect(cut?.parts?.[1]).toEqual({
      asked: "What should I ask?",
      answer: "Ask whether the $18 a seat holds for all 40 seats",
      advice: true,
    });
    const wrong = settle(
      prepReport("Ask what the export add-on costs."),
      [],
      prepEvidence,
      prepAsk,
      [0, 1],
      { advice: new Set([1]) }
    );
    expect(
      leadLines(wrong ?? {}, words).some((line) => line.includes("suggestion"))
    ).toBe(false);
  });
});

/** A factual part, "What is the late fee?", that the worker marked as advice, with its answer. */
function lateFee(answer: string): WorkerReport {
  return {
    claims: [{ text: "The late fee is 1% a month.", evidence: ["inv"] }],
    could_not_check: [],
    parts: [
      { asked: "What is the late fee?", answer, rests_on: [0], advice: true },
    ],
  };
}

/**
 * The step's cold check (decision SXS2-P2-14): the worker's own mark was the only gate on an
 * advice part, and its words were held to the pages read under its facts, not the facts' own words.
 */
describe("an advice part rests on the decision layer's reading and on its facts' own words (SXS2-P2-14)", () => {
  const invoice: EvidenceItem = page(
    "inv",
    "Late fee: 1% a month, rising to 2% after 90 days. Pay to account 004512887."
  );
  const ask = "What is the late fee on this invoice, and where do I pay?";
  const answer =
    "The late fee is 2% a month, so pay to account 004512887 today.";

  it("answers a factual part the worker marked as advice from its facts, where the decision layer does not read it as asking what to do", () => {
    const lead = settle(lateFee(answer), [0], [invoice], ask);
    expect(leadLines(lead ?? {}, words)).toEqual([
      "What is the late fee: The late fee is 1% a month.",
    ]);
  });

  it("holds a suggestion to the figures and links of its stood facts' own words and their request, never the page's", () => {
    const lead = settle(lateFee(answer), [0], [invoice], ask, [], {
      advice: new Set([0]),
    });
    const said = leadLines(lead ?? {}, words).join("\n");
    expect(said).not.toMatch(/2%|004512887/u);
    // A suggestion whose figures its fact states is said as one.
    const kept = settle(
      lateFee("Pay before the 1% a month starts to run."),
      [0],
      [invoice],
      ask,
      [],
      { advice: new Set([0]) }
    );
    expect(leadLines(kept ?? {}, words)).toEqual([
      "What is the late fee (my suggestion): Pay before the 1% a month starts to run.",
    ]);
  });
});
