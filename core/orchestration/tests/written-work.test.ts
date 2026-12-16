/**
 * Work they asked us to write arrives as written work (decisions RSA107, RSA109), the founder's
 * asks of 2026-12-06: "draft a 4-line cold email to the first one" went out as "Four-line cold
 * email:" with two facts about the hotel under it and no email, and "rewrite the headline three
 * ways" went out with no headline. A worker hands back what it wrote apart from its findings; the
 * decision layer reads that they asked for it; every fact inside it is still held to what was read.
 * Made-up hotels, pages and figures.
 */
import { describe, expect, it } from "vitest";
import {
  jobLeadForMessage,
  leadLines,
  pickLineHeld,
  writtenKey,
  writtenToAsk,
} from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { settleCarefully } from "./careful-reader";
import { leadWordsFor } from "@tests/helpers/lead-words";
import { seedPrompts } from "@tests/helpers/prompts";
import { writtenLabelWords } from "../../judge/lead-asks";

const words = leadWordsFor({});

const hotelAsk =
  "Find 5 boutique hotels in Jaipur with under 50 rooms that don't take bookings on their own website. For each: name, website, a contact email or phone taken from their own site, and one line on what their site is missing. Give it to me as a spreadsheet, and draft a 4-line cold email to the first one pitching a booking widget. Don't send anything.";

const homepage: EvidenceItem = {
  id: "p1",
  kind: "page",
  source: "web_fetch",
  url: "https://kesarhaveli.example/",
  text: "Kesar Haveli, a boutique heritage hotel in Jaipur with 14 rooms. Write to stay@kesarhaveli.example to ask for a room.",
};
const faq: EvidenceItem = {
  id: "p2",
  kind: "page",
  source: "web_fetch",
  url: "https://kesarhaveli.example/faq",
  text: "A booking request is not a confirmation. We email you an offer; once you accept it, we confirm by email.",
};

const hotelClaims = [
  {
    text: "Kesar Haveli's official homepage lists 14 rooms and stay@kesarhaveli.example.",
    evidence: ["p1"],
  },
  {
    text: "Kesar Haveli's booking request is not a confirmation; its FAQ describes an emailed offer, acceptance and confirmation.",
    evidence: ["p2"],
  },
];

/** The live hand-back's shape, with the email it now hands back apart from its findings. */
function hotelReport(over: Partial<WorkerReport> = {}): WorkerReport {
  return {
    claims: hotelClaims,
    could_not_check: ["Four more hotels under 50 rooms with no booking engine"],
    parts: [
      { asked: "Spreadsheet", answer: "One prospect.", rests_on: [0, 1] },
      {
        asked: "Four-line cold email",
        answer: "See the email.",
        rests_on: [0, 1],
      },
    ],
    written: [
      {
        asked: "Cold email",
        text: [
          "Hi Kesar Haveli team,",
          "I noticed your site takes booking requests by email, with an offer and a confirmation after it.",
          "A booking widget could fill your 14 rooms directly and cut 40% of the back-and-forth.",
          "Could I show you how it works this week?",
        ].join("\n"),
        rests_on: [0, 1],
      },
    ],
    ...over,
  };
}

/**
 * Settled as `concludeWorker` settles it, with a careful reader's answers to each question: a
 * written line is cut only where it is read clearly as stating what no fact states (RSA112), here
 * the lines named in `invents`.
 */
function settled(
  report: WorkerReport,
  request: string,
  evidence: readonly EvidenceItem[],
  asWritten: ReadonlySet<number>,
  invents: ReadonlySet<string> = new Set()
) {
  const input = {
    report,
    stood: new Set(report.claims.map(({ text }) => text)),
    evidence,
    request,
    asWritten,
  };
  const writtenCut = new Set(
    writtenToAsk(input).flatMap((line) =>
      invents.has(line.line) ? [writtenKey(line.line, line.facts)] : []
    )
  );
  return settleCarefully({ ...input, writtenCut });
}

describe("a draft they asked for arrives whole, its facts held (RSA107)", () => {
  const lead = settled(hotelReport(), hotelAsk, [homepage, faq], new Set([0]));

  it("delivers the email under the form they asked for, leading what backs it", () => {
    expect(lead?.written).toEqual([
      {
        asked: "Cold email",
        lines: [
          "Hi Kesar Haveli team,",
          "I noticed your site takes booking requests by email, with an offer and a confirmation after it.",
          "Could I show you how it works this week?",
        ],
        cut: 1,
      },
    ]);
    const lines = leadLines(lead ?? {}, words);
    expect(lines.slice(0, 4)).toEqual([
      "Cold email:",
      "Hi Kesar Haveli team,",
      "I noticed your site takes booking requests by email, with an offer and a confirmation after it.",
      "Could I show you how it works this week?",
    ]);
    // The message's lead says it the same way, first.
    expect(jobLeadForMessage([lead], words, []).lines.slice(0, 2)).toEqual([
      "Cold email:",
      "Hi Kesar Haveli team,",
    ]);
  });

  it("cuts the line holding a figure nothing read gives (40%), never inside it", () => {
    expect(lead?.written?.[0]?.lines.join("\n")).not.toContain("40%");
    expect(lead?.written?.[0]?.lines.join("\n")).not.toContain("14 rooms");
  });

  it("says no label of a part with another part's facts under it", () => {
    const asked = (lead?.parts ?? []).map((part) => part.asked);
    expect(asked).not.toContain("Four-line cold email");
    const said = leadLines(lead ?? {}, words).join("\n");
    // Each fact once: the spreadsheet's facts are not said again under the email's label.
    expect(said.split("lists 14 rooms").length).toBeLessThanOrEqual(2);
  });

  it("says nothing of a piece the decision layer read clearly as no work they asked to have written (RSA111)", () => {
    const unread = settled(hotelReport(), hotelAsk, [homepage, faq], new Set());
    expect(unread?.written).toBeUndefined();
    expect(leadLines(unread ?? {}, words).join("\n")).not.toContain(
      "Hi Kesar Haveli team,"
    );
  });

  it("keeps a line whose quote no page gives out: a draft never puts words in a page's mouth", () => {
    const quoted = settled(
      hotelReport({
        written: [
          {
            asked: "Cold email",
            text: 'Your FAQ says "we never answer emails".\nCould I show you how it works this week?',
            rests_on: [1],
          },
        ],
      }),
      hotelAsk,
      [homepage, faq],
      new Set([0])
    );
    expect(quoted?.written?.[0]?.lines).toEqual([
      "Could I show you how it works this week?",
    ]);
  });
});

describe("a line of the draft is ours unless it states a fact nothing backs (RSA112)", () => {
  const pitch = "A booking widget would let guests book directly on your site.";
  const pool = "Your rooftop pool would look great on a booking page.";
  const email = (lines: readonly string[]) =>
    hotelReport({
      written: [
        { asked: "Cold email", text: lines.join("\n"), rests_on: [0, 1] },
      ],
    });

  it("keeps the pitch, which the decision layer read unsure (0.74 against the old 0.8 bar)", () => {
    // Journey 2 of the round before: the pitch left out with no word. Unread or unsure goes.
    const lead = settled(
      email([
        "Hi Kesar Haveli team,",
        pitch,
        "Could I show you how it works this week?",
      ]),
      hotelAsk,
      [homepage, faq],
      new Set([0])
    );
    expect(lead?.written?.[0]?.lines).toEqual([
      "Hi Kesar Haveli team,",
      pitch,
      "Could I show you how it works this week?",
    ]);
    expect(lead?.written?.[0]?.cut).toBeUndefined();
  });

  it("cuts a figure-free invented fact on the decision layer's clear yes, counting the cut", () => {
    const lead = settled(
      email(["Hi Kesar Haveli team,", pool, pitch]),
      hotelAsk,
      [homepage, faq],
      new Set([0]),
      new Set([pool])
    );
    expect(lead?.written?.[0]?.lines).toEqual(["Hi Kesar Haveli team,", pitch]);
    expect(lead?.written?.[0]?.cut).toBe(1);
  });

  it("still holds every figure nothing read gives by code, whatever the reading", () => {
    const lead = settled(
      email([
        "Hi Kesar Haveli team,",
        "Guests rate you 4.9 stars, so a widget would pay off.",
      ]),
      hotelAsk,
      [homepage, faq],
      new Set([0])
    );
    expect(lead?.written?.[0]?.lines).toEqual(["Hi Kesar Haveli team,"]);
    expect(lead?.written?.[0]?.cut).toBe(1);
  });
});

/** A written line's key, as the settle reads its reading. */
const keyOf = (line: { line: string; facts: readonly string[] }) =>
  writtenKey(line.line, line.facts);

/**
 * Settled as `concludeWorker` settles it with the decision layer's line reading as given: lines in
 * `invents` read clearly as inventing, lines in `unread` given no reading at all (RSA119), and the
 * plain label from the registry's seeds (RSA118).
 */
function settledRead(
  report: WorkerReport,
  request: string,
  evidence: readonly EvidenceItem[],
  read: {
    readonly invents?: ReadonlySet<string>;
    readonly unread?: ReadonlySet<string>;
  } = {}
) {
  const input = {
    report,
    stood: new Set(report.claims.map(({ text }) => text)),
    evidence,
    request,
    asWritten: new Set((report.written ?? []).map((_, at) => at)),
    draftLabel: writtenLabelWords(seedPrompts).text,
  };
  const asked = writtenToAsk(input);
  return {
    asked,
    lead: settleCarefully({
      ...input,
      writtenCut: new Set(
        asked.flatMap((line) =>
          read.invents?.has(line.line) === true ? [keyOf(line)] : []
        )
      ),
      writtenAnswered: new Set(
        asked.flatMap((line) =>
          read.unread?.has(line.line) === true ? [] : [keyOf(line)]
        )
      ),
    }),
  };
}

const piece = (asked: string, lines: readonly string[]): WorkerReport => ({
  claims: [],
  could_not_check: [],
  written: [{ asked, text: lines.join("\n"), rests_on: [] }],
});

describe("a capitalised word is no name by itself in written work (RSA118)", () => {
  const agendaAsk =
    "Erstelle auf Deutsch eine Tagesordnung für das Treffen am Donnerstag mit Brightpath Logistics über die Vertragsverlängerung.";
  const agenda = [
    "1. Begrüßung und Ziele",
    "2. Rückblick auf die Zusammenarbeit",
    "3. Bedingungen der Verlängerung",
    "4. Nächste Schritte",
  ];

  it("delivers a German agenda whole: every line is asked, marked, and the reading decides", () => {
    const { asked, lead } = settledRead(
      piece("Tagesordnung", agenda),
      agendaAsk,
      []
    );
    expect(lead?.written).toEqual([{ asked: "Tagesordnung", lines: agenda }]);
    expect(lead?.writtenDropped).toBeUndefined();
    // The nouns' capitals only mark the lines, so each is put to the question.
    expect(asked.filter(({ named }) => named === true)).toHaveLength(4);
  });

  it("delivers Spanish lines opening on ¡ and ¿", () => {
    const lines = [
      "¡Gran noticia! Crumb & Co ya entrega en todo Pune.",
      "¿Quieres probarlo? Escríbenos hoy.",
    ];
    const { lead } = settledRead(
      piece("Mensaje de WhatsApp", lines),
      "Escribe un mensaje de WhatsApp en español para anunciar que Crumb & Co ya entrega en todo Pune.",
      []
    );
    expect(lead?.written?.[0]?.lines).toEqual(lines);
    expect(lead?.written?.[0]?.cut).toBeUndefined();
  });

  it("delivers English Title Case headlines whole", () => {
    const headlines = [
      "1. Your Small Business Books, Handled",
      "2. Send Invoices and Track Spending in One Place",
      "3. Get Paid Faster",
    ];
    const { lead } = settledRead(
      piece("Headlines", headlines),
      "Rewrite our homepage headline three ways for a small business bookkeeping app.",
      []
    );
    expect(lead?.written?.[0]?.lines).toEqual(headlines);
  });

  it("still cuts a line read clearly as inventing, and a figure nothing gives by code", () => {
    const { lead } = settledRead(
      piece("Tagesordnung", [
        ...agenda,
        "5. Rückblick auf die Strafe von Brightpath",
        "6. Budget von 40.000 Euro",
      ]),
      agendaAsk,
      [],
      { invents: new Set(["Rückblick auf die Strafe von Brightpath"]) }
    );
    expect(lead?.written?.[0]?.lines).toEqual(agenda);
    expect(lead?.written?.[0]?.cut).toBe(2);
  });

  it("holds the piece whole where a line whose capitals no reading passed had no answer (RSA123)", () => {
    const { lead } = settledRead(
      piece("Note", [
        "Hi all,",
        "Ring Neha first, she signed off the pilot.",
        "Shall we meet on it this week?",
      ]),
      "Write a short note to my team about the pilot.",
      [],
      {
        unread: new Set([
          "Ring Neha first, she signed off the pilot.",
          "Shall we meet on it this week?",
        ]),
      }
    );
    // Nothing checked the marked line and nothing found it wrong: the piece is held and counted
    // as unread, never as cut or unbacked.
    expect(lead?.written).toBeUndefined();
    expect(lead?.writtenUnread).toBe(1);
    expect(lead?.writtenDropped).toBeUndefined();
  });

  it("delivers the piece where only an unmarked line had no answer, counted as unchecked (RSA119)", () => {
    const { lead } = settledRead(
      piece("Note", ["Hi all,", "Shall we meet on it this week?"]),
      "Write a short note to my team about the pilot.",
      [],
      { unread: new Set(["Shall we meet on it this week?"]) }
    );
    expect(lead?.written?.[0]?.lines).toEqual([
      "Hi all,",
      "Shall we meet on it this week?",
    ]);
    expect(lead?.written?.[0]?.unchecked).toBe(1);
    expect(lead?.writtenUnread).toBeUndefined();
  });

  it("reads ¡ and ¿ as opening a sentence: no line is marked for its first word (RSA123)", () => {
    const { asked } = settledRead(
      piece("Mensaje", [
        "¡Hola a todos!",
        "¿Abrimos una cuenta esta semana?",
        "Hasta pronto. ¡Gracias!",
      ]),
      "Escribe un mensaje corto para el equipo.",
      []
    );
    expect(asked.filter(({ named }) => named === true)).toEqual([]);
  });

  it("still marks a word inside a sentence opened by ¡ that nothing gives", () => {
    const { asked } = settledRead(
      piece("Mensaje", ["¡Nos vemos en Valencia!"]),
      "Escribe un mensaje corto para el equipo.",
      []
    );
    expect(asked.filter(({ named }) => named === true)).toHaveLength(1);
  });
});

describe("a piece is never dropped unsaid (RSA117) and its label never drops it (RSA118)", () => {
  it("goes under the plain label where its own label names what nothing gives", () => {
    const lines = [
      "नमस्ते सब, इस शनिवार सुबह 7 बजे योग क्लास पार्क में होगी।",
      "अपनी मैट साथ लाना न भूलें।",
    ];
    const { lead } = settledRead(
      piece("WhatsApp message", lines),
      "मेरे योग क्लास ग्रुप के लिए हिंदी में एक व्हाट्सऐप मैसेज लिखो: इस शनिवार सुबह 7 बजे क्लास पार्क में होगी।",
      []
    );
    expect(lead?.written).toEqual([{ asked: "Draft", lines }]);
  });

  it("goes under the plain label where its label states a figure nothing gives", () => {
    const lines = [
      "1. 経理を、もっとシンプルに。",
      "2. 請求書も経費も、ひとつの場所で。",
      "3. 入金までを、もっと速く。",
    ];
    const { lead } = settledRead(
      piece("見出し3案", lines),
      "Ledgerlyのホームページを読んで、見出しを日本語で書き直して。",
      []
    );
    expect(lead?.written?.[0]?.asked).toBe("Draft");
    expect(lead?.written?.[0]?.lines).toEqual(lines);
  });

  it("counts a piece with no line left, so the chat says it was held back", () => {
    const { lead } = settledRead(
      piece("Cold email", [
        "Guests rate you 4.9 stars.",
        "Your rooftop pool is the best in town.",
      ]),
      hotelAsk,
      [],
      { invents: new Set(["Your rooftop pool is the best in town."]) }
    );
    expect(lead?.written).toBeUndefined();
    expect(lead?.writtenDropped).toBe(1);
  });
});

const landingAsk =
  "Read https://ultraagent.example the way a skeptical CFO at a 200-person company would. Give me the 3 objections they'd raise, then rewrite the headline and the line under it three ways, each under 12 words.";

const landing: EvidenceItem = {
  id: "l1",
  kind: "page",
  source: "web_fetch",
  url: "https://ultraagent.example/",
  text: "Consider it done. The examples below are made up. The beta is free. You need a Telegram account and an invite.",
};

const landingClaims = [
  {
    text: 'The homepage says "Consider it done" and labels its examples as made up.',
    evidence: ["l1"],
  },
  { text: "The beta is free.", evidence: ["l1"] },
  {
    text: "Using it needs a Telegram account and an invite.",
    evidence: ["l1"],
  },
];

function landingReport(): WorkerReport {
  return {
    claims: landingClaims,
    could_not_check: [],
    written: [
      {
        asked: "Objections a CFO would raise",
        text: [
          "1. There is no proof it saves money: the homepage labels its examples as made up.",
          "2. A free beta says nothing of what it will cost once it is paid.",
          "3. Needing a Telegram account and an invite is hard to roll out to a whole company.",
        ].join("\n"),
        rests_on: [0, 1, 2],
      },
      {
        asked: "Three new headlines",
        text: [
          "1. Your errands, done in chat. Line: Ask once, see real work back.",
          "2. Hand it off in a message. Line: It books, drafts and checks for you.",
          "3. One chat for the busywork. Line: Free while in beta.",
        ].join("\n"),
        rests_on: [1],
      },
    ],
  };
}

describe("objections and rewritten headlines arrive as written work (RSA107)", () => {
  const lead = settled(landingReport(), landingAsk, [landing], new Set([0, 1]));

  it("delivers each objection as reasoning tied to the fact it rests on", () => {
    expect(lead?.written?.[0]).toEqual({
      asked: "Objections a CFO would raise",
      lines: [
        "1. There is no proof it saves money: the homepage labels its examples as made up.",
        "2. A free beta says nothing of what it will cost once it is paid.",
        "3. Needing a Telegram account and an invite is hard to roll out to a whole company.",
      ],
    });
  });

  it("delivers all three headlines, each with the line under it", () => {
    expect(lead?.written?.[1]?.asked).toBe("Three new headlines");
    expect(lead?.written?.[1]?.lines).toHaveLength(3);
    const said = leadLines(lead ?? {}, words);
    expect(said[0]).toBe("Objections a CFO would raise:");
    expect(said).toContain("Three new headlines:");
  });
});

describe("'I haven't named a pick' only where they asked us to choose (RSA109)", () => {
  const restaurant =
    "Find a well-rated South Indian restaurant in Indiranagar, Bengaluru that takes online reservations, and get a table for 2 next Saturday at 8pm as far as the final step. Show me exactly what you'd confirm before doing it.";
  const pdf =
    "Make me a PDF comparing three payroll providers for a 10-person team.";
  const compare = "Wise or a bank transfer for the meal kit payments?";

  it("is no pick asked by their words on the restaurant or the file ask", () => {
    // So the line rests on the decision layer's reading alone there.
    expect(
      pickLineHeld({
        request: restaurant,
        oneAsked: undefined,
        chooseAsk: undefined,
      })
    ).toBe(false);
    expect(
      pickLineHeld({ request: pdf, oneAsked: undefined, chooseAsk: undefined })
    ).toBe(false);
  });

  it.each([
    [
      "a do-ask the one-option reading calls asked (book a table)",
      restaurant,
      "asked",
    ],
    ["a do-ask with the one-option reading unread", restaurant, undefined],
    ["an ask to make a file", pdf, undefined],
  ] as const)(
    "holds the line on %s, read clearly as no ask to choose",
    (_, request, oneAsked) => {
      expect(pickLineHeld({ request, oneAsked, chooseAsk: "not_asked" })).toBe(
        true
      );
    }
  );

  it.each([
    ["read clearly as asking to choose", "asked"],
    ["unread (kept, as before)", undefined],
  ] as const)("keeps the line on a choose-ask %s", (_, chooseAsk) => {
    expect(
      pickLineHeld({ request: compare, oneAsked: undefined, chooseAsk })
    ).toBe(false);
    expect(
      pickLineHeld({ request: compare, oneAsked: "asked", chooseAsk })
    ).toBe(false);
  });

  it("holds it on a clear no to one option, as before (SXS2-P2-12)", () => {
    expect(
      pickLineHeld({
        request: compare,
        oneAsked: "not_asked",
        chooseAsk: undefined,
      })
    ).toBe(true);
  });

  it("keeps it on their words plainly asking which or the best, whatever the reading", () => {
    for (const request of [
      "Find me the best coworking space in Indiranagar.",
      "Which bank should I use for my business account?",
    ]) {
      expect(
        pickLineHeld({ request, oneAsked: "not_asked", chooseAsk: "not_asked" })
      ).toBe(false);
    }
  });
});
