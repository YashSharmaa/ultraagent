/**
 * OWN4: a ranking is a lawful place for our judgment. Its order and reasons are said as ours, each
 * held by code to what stood: an option stands where a fact under it, or their own words, name it;
 * a row of their records stands where its line stood; a reason is cut at a figure or a name nothing
 * states, and at an act in a job that changes nothing; and with a ranking standing, neither "I
 * haven't named a pick" nor the gap under a pick is said. Made-up sectors, firms and figures.
 */
import { describe, expect, it } from "vitest";
import {
  aboutKey,
  choiceKey,
  factsToAskAbout,
  jobLeadForMessage,
  leadLines,
} from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { carefulReader, settleCarefully } from "./careful-reader";
import { leadWordsFor } from "@tests/helpers/lead-words";

const words = leadWordsFor({
  pickLead: "My pick: {{choice}}.",
  pickDoubt: "I couldn't double-check this part a second way: {{doubt}}",
  pickUnsettled:
    "I haven't named a pick, because nothing I found backs one over the others.",
  partNotFound: "{{part}}: I couldn't find this in what I read.",
  partDoubt:
    "{{part}} (I couldn't double-check this one a second way): {{answer}}",
  partAdvice: "{{part}} (my suggestion): {{answer}}",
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

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

const evidence = [
  page(
    "p1",
    "Registered disability support providers grew 14% to 21,400 in 2025."
  ),
  page(
    "p2",
    "Aged care has 2,700 approved providers, most with no booking system."
  ),
  page(
    "p3",
    "Childcare services number 9,100; Brightside already sells there."
  ),
];

const claims = [
  {
    text: "Registered disability support providers grew 14% to 21,400 in 2025.",
    evidence: ["p1"],
  },
  {
    text: "Aged care has 2,700 approved providers, most with no booking system.",
    evidence: ["p2"],
  },
  {
    text: "Childcare services number 9,100, and Brightside already sells there.",
    evidence: ["p3"],
  },
];

function settled(
  report: WorkerReport,
  options: {
    readonly stood?: readonly number[];
    readonly wrong?: readonly number[];
    readonly request?: string;
    readonly readOnly?: boolean;
    readonly more?: readonly EvidenceItem[];
    readonly about?: ReadonlySet<string>;
  } = {}
) {
  const stood = options.stood ?? report.claims.map((_, at) => at);
  const wrong = options.wrong ?? [];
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
    evidence: [...evidence, ...(options.more ?? [])],
    request:
      options.request ??
      "Which sectors in Australia should we go after first? Low hanging fruit only.",
    readOnly: options.readOnly,
    // The decision layer's answers a test gives, beside a careful reader's for the facts plainly
    // about their option (sb-fix-2: the worker's own options lean on the decision layer too).
    about: new Set([
      ...(options.about ?? []),
      ...carefulReader(
        report,
        options.request ??
          "Which sectors in Australia should we go after first? Low hanging fruit only."
      ),
    ]),
  });
}

const base: WorkerReport = {
  claims,
  could_not_check: [],
  ranking: {
    items: [
      {
        option: "Disability support providers",
        reason: "Strongest fit: providers grew 14% to 21,400 in 2025.",
        rests_on: [0],
      },
      {
        option: "Aged care",
        reason: "2,700 approved providers, most with no booking system.",
        rests_on: [1],
      },
    ],
    skip: {
      option: "Childcare services",
      reason: "Brightside already sells there.",
      rests_on: [2],
    },
    caveat: "Public sources can't show whether you already have clients there.",
    next: { kind: "target_list", detail: "20 to 30 named providers" },
  },
};

/**
 * The decision layer's clear yes that "Registered disability support providers ..." is about
 * disability support providers: a capitalised word right before a name, at a sentence's opening
 * too, may carry it on ("New York", "Western Sydney"), so code no longer reads it whole and the
 * fact is asked (sb-fix-1, F12).
 */
const disabilityRead = new Set([
  aboutKey("Disability support providers", claims[0]?.text ?? ""),
]);

describe("a ranking, settled by code and said as ours (OWN4)", () => {
  it("keeps an item a stood fact names, with its reason, and the skip and caveat held the same way", () => {
    const lead = settled(base, { about: disabilityRead });
    expect(lead?.ranking?.items).toEqual([
      {
        option: "Disability support providers",
        reason: "Strongest fit: providers grew 14% to 21,400 in 2025.",
        facts: [claims[0]?.text],
      },
      {
        option: "Aged care",
        reason: "2,700 approved providers, most with no booking system.",
        facts: [claims[1]?.text],
      },
    ]);
    expect(lead?.ranking?.skip).toEqual({
      option: "Childcare services",
      reason: "Brightside already sells there.",
      facts: [claims[2]?.text],
    });
    expect(leadLines(lead ?? {}, words)).toEqual([
      "Where I'd start, best first:",
      "1. Disability support providers: Strongest fit: providers grew 14% to 21,400 in 2025.",
      "2. Aged care: 2,700 approved providers, most with no booking system.",
      "I'd skip Childcare services: Brightside already sells there.",
      "One thing I couldn't see: Public sources can't show whether you already have clients there.",
    ]);
    expect(lead?.ranking?.next).toEqual({
      kind: "target_list",
      detail: "20 to 30 named providers",
    });
  });

  it("never ranks an option of theirs no fact is lent, nor lends it another option's figure", () => {
    const lead = settled(
      {
        ...base,
        ranking: {
          items: [
            {
              option: "Physio clinics",
              reason:
                "None of the pages read lists a booking plan for them yet.",
              rests_on: [1],
            },
          ],
        },
      },
      { request: "Physio clinics or aged care, which first?" }
    );
    // No fact under it is about physio clinics, so it is not ranked at all: an option of theirs
    // with no fact lent it is said as unsettled, as a pick of theirs is (sb-fix-3, the fifth
    // check's high; before, the worker's own reason went out under it held to their request).
    expect(lead?.ranking).toBeUndefined();
    // A fact about aged care lends physio clinics none of its figures (the step's cold check).
    const borrowed = settled(
      {
        ...base,
        ranking: {
          items: [
            {
              option: "Physio clinics",
              reason: "Aged care has 2,700 approved providers.",
              rests_on: [1],
            },
          ],
        },
      },
      { request: "Physio clinics or aged care, which first?" }
    );
    expect(borrowed?.ranking).toBeUndefined();
  });

  it("drops an item whose facts were all found wrong, and keeps the rest", () => {
    const lead = settled(base, { stood: [1, 2], wrong: [0] });
    expect(lead?.ranking?.items.map(({ option }) => option)).toEqual([
      "Aged care",
    ]);
  });

  it("marks an item resting only on a fact nothing read could confirm", () => {
    const lead = settled(base, { stood: [1, 2], about: disabilityRead });
    expect(lead?.ranking?.items[0]).toEqual({
      option: "Disability support providers",
      reason: "Strongest fit: providers grew 14% to 21,400 in 2025.",
      doubted: true,
      facts: [claims[0]?.text],
    });
  });

  it("cuts a reason at a figure or a name nothing states", () => {
    const lead = settled({
      ...base,
      ranking: {
        items: [
          {
            option: "Aged care",
            reason:
              "2,700 approved providers, about 40% of them in Victoria, so call Northgate first.",
            rests_on: [1],
          },
        ],
      },
    });
    expect(lead?.ranking?.items[0]?.reason).toBe("2,700 approved providers");
  });

  it("says a row of their records by its line, where that line stood", () => {
    const line =
      "Avery Quill (lumen-dental.example): 17 email threads before 1 June 2026 and none since.";
    const records: EvidenceItem = {
      id: "r1",
      kind: "connector",
      source: "connector_records",
      text: "{}",
    };
    const report: WorkerReport = {
      claims: [{ text: line, evidence: ["r1"] }],
      could_not_check: [],
      ranking: {
        items: [
          {
            row: "m1.4",
            reason: "Your busiest client contact before June.",
            rests_on: [0],
          },
        ],
      },
    };
    const lead = settled(report, {
      more: [records],
      request: "Who have I not messaged in a while?",
    });
    expect(leadLines(lead ?? {}, words)).toEqual([
      "Where I'd start, best first:",
      `1. ${line} Your busiest client contact before June.`,
    ]);
    const gone = settled(report, {
      more: [records],
      stood: [],
      wrong: [0],
      request: "Who have I not messaged in a while?",
    });
    expect(gone?.ranking).toBeUndefined();
  });

  it("cuts an act from a reason in a job that changes nothing", () => {
    const lead = settled(
      {
        ...base,
        ranking: {
          items: [
            {
              option: "Aged care",
              reason:
                "2,700 approved providers, and I emailed the largest one.",
              rests_on: [1],
            },
          ],
        },
      },
      { readOnly: true }
    );
    expect(lead?.ranking?.items[0]?.reason).toBe("2,700 approved providers");
  });

  it("says no 'I haven't named a pick' and no gap under a pick where a ranking stands", () => {
    const lead = settled({
      ...base,
      pick: {
        choice: "Something nothing names",
        reason: "Because.",
        rests_on: [0],
      },
    });
    expect(lead?.pick).toBeUndefined();
    const message = jobLeadForMessage([lead], words, [
      "I couldn't find out: their current clients.",
    ]);
    expect(message.lines).not.toContain(words.pickUnsettled);
    expect(message.placed).toBe(false);
    expect(message.lines.join("\n")).not.toContain("I couldn't find out");
  });

  // The step's cold check (fl-cold-truth, ranking.mts): a skip held to a fact nothing read could
  // confirm went out bare, and an option named only in their words said another option's figure.
  it("says what to skip with its marker where only a fact nothing read could confirm gives its reason", () => {
    const lead = settled(
      {
        claims,
        could_not_check: [],
        ranking: {
          items: [
            {
              option: "Disability support providers",
              reason: "Strongest fit: providers grew 14% to 21,400 in 2025.",
              rests_on: [0],
            },
          ],
          skip: {
            option: "Childcare services",
            reason: "Brightside already sells to its 9,100 services.",
            rests_on: [2],
          },
        },
      },
      { stood: [0, 1], about: disabilityRead }
    );
    const said = leadLines(lead ?? {}, words);
    expect(said).toContain(
      "I'd skip Childcare services (I couldn't double-check this one a second way): Brightside already sells to its 9,100 services."
    );
    expect(said).not.toContain(
      "I'd skip Childcare services: Brightside already sells to its 9,100 services."
    );
  });

  it("never says another option's figure under an option named only in their words", () => {
    const lead = settled(
      {
        claims,
        could_not_check: [],
        ranking: {
          items: [
            {
              option: "Childcare services",
              reason: "2,700 approved providers, most with no booking system.",
              rests_on: [1],
            },
            {
              option: "Aged care",
              reason: "2,700 approved providers, most with no booking system.",
              rests_on: [1],
            },
          ],
        },
      },
      {
        request: "Should we go after childcare services or aged care first?",
        // Each is a choice of theirs: only the decision layer's clear yes lends a fact (F11),
        // and a fact naming the other is refused even on a yes.
        about: new Set([
          aboutKey("Aged care", claims[1]?.text ?? ""),
          aboutKey("Childcare services", claims[1]?.text ?? ""),
        ]),
      }
    );
    const said = leadLines(lead ?? {}, words).join("\n");
    expect(said).not.toMatch(/Childcare services[^\n]*2,700/u);
    expect(said).toContain(
      "Aged care: 2,700 approved providers, most with no booking system."
    );
    // The fact about aged care is under aged care alone.
    const childcare = lead?.ranking?.items.find(
      ({ option }) => option === "Childcare services"
    );
    expect(childcare?.facts ?? []).not.toContain(claims[1]?.text);
  });
  // The held-out check (H11, H14, H19): an option named only in their words, or a yes, lent no
  // figure by a fact under it worded another way, so the item and the skip vanished whenever the
  // reason carried a figure (OWN56).
  it("lends an option their words name the figures of a fact under it that names no other option", () => {
    const roles: WorkerReport = {
      claims: [
        {
          text: "Project manager roles at financial institutions take 52 days to fill on average.",
          evidence: ["q1"],
        },
        {
          text: "Data engineers at financial institutions earn a median A$165,000.",
          evidence: ["q2"],
        },
      ],
      could_not_check: [],
      ranking: {
        items: [
          {
            option: "Project managers",
            reason: "Hardest to find: 52 days to fill on average.",
            rests_on: [0],
          },
        ],
        skip: {
          option: "Data engineers",
          reason: "Dearest, at a median A$165,000.",
          rests_on: [1],
        },
      },
    };
    const more = [
      page(
        "q1",
        "Project manager roles at financial institutions take 52 days to fill on average."
      ),
      page(
        "q2",
        "Data engineers at financial institutions earn a median A$165,000."
      ),
    ];
    const request =
      "Should I hire project managers or data engineers first at mid-size financial firms?";
    // Choices of theirs lean on the decision layer's clear yes alone (sb-fix-1, F11).
    expect(settled(roles, { request, more })?.ranking).toBeUndefined();
    const lead = settled(roles, {
      request,
      more,
      about: new Set([
        aboutKey("Project managers", roles.claims[0]?.text ?? ""),
        // The skip is asked as setting aside (sb-fix-2).
        aboutKey("Data engineers", roles.claims[1]?.text ?? "", "set_aside"),
      ]),
    });
    expect(lead?.ranking?.items).toEqual([
      {
        option: "Project managers",
        reason: "Hardest to find: 52 days to fill on average.",
        facts: [roles.claims[0]?.text],
      },
    ]);
    expect(lead?.ranking?.skip?.reason).toBe("Dearest, at a median A$165,000.");
    // A yes their words give, resting on a fact that names no other option: lent only on the
    // decision layer's clear yes that it is about their question (OWN95; one shared word lent it
    // before).
    const dog = "A medium dog costs about A$3,200 a year to keep.";
    const yesOn = (about?: ReadonlySet<string>) =>
      settled(
        {
          claims: [{ text: dog, evidence: ["q3"] }],
          could_not_check: [],
          ranking: {
            items: [
              {
                option: "Yes",
                reason: "Worth it if A$3,200 a year fits the budget.",
                rests_on: [0],
              },
            ],
          },
        },
        {
          request: "Is a dog worth it for us, yes or no?",
          more: [page("q3", dog)],
          about,
        }
      );
    expect(yesOn()?.ranking).toBeUndefined();
    expect(
      yesOn(new Set([aboutKey("Yes", dog)]))?.ranking?.items[0]?.reason
    ).toBe("Worth it if A$3,200 a year fits the budget.");
    // The fact under it names the other option they asked about: it lends nothing (CZ1).
    const other = settled(
      {
        ...roles,
        ranking: {
          items: [
            {
              option: "Project managers",
              reason: "Cheaper than a median A$165,000.",
              rests_on: [1],
            },
          ],
        },
      },
      { request, more }
    );
    expect(other?.ranking).toBeUndefined();
  });

  /** One option ranked on one fact, under a request of theirs, as a careful reader settles it. */
  const oneOn = (
    option: string,
    fact: string,
    request: string,
    about?: ReadonlySet<string>
  ) =>
    settled(
      {
        claims: [{ text: fact, evidence: ["r1"] }],
        could_not_check: [],
        ranking: {
          items: [{ option, reason: fact, rests_on: [0] }],
        },
      },
      { request, more: [page("r1", fact)], about }
    )?.ranking?.items ?? [];

  it("reads their alternatives past an article, so a rival is never 'a' or 'a data' (OWN71)", () => {
    const request =
      "Should we hire a project manager or a data engineer first, at our size?";
    const roles: WorkerReport = {
      claims: [
        {
          text: "Data engineers take 61 days to hire and earn a median A$165,000.",
          evidence: ["s1"],
        },
        {
          text: "Project management roles pay a median A$140,000.",
          evidence: ["s2"],
        },
      ],
      could_not_check: [],
      ranking: {
        items: [
          {
            option: "Data engineer",
            reason: "Hardest to find: 61 days to hire.",
            rests_on: [0],
          },
        ],
        skip: {
          option: "Project manager",
          reason: "Easier to fill later.",
          rests_on: [1],
        },
      },
    };
    const lead = settled(roles, {
      request,
      more: [
        page("s1", roles.claims[0]?.text ?? ""),
        page("s2", roles.claims[1]?.text ?? ""),
      ],
      about: new Set([aboutKey("Data engineer", roles.claims[0]?.text ?? "")]),
    });
    // Its own fact, in the plural, is lent: the figure stands, read past "a data".
    expect(lead?.ranking?.items).toEqual([
      {
        option: "Data engineer",
        reason: "Hardest to find: 61 days to hire.",
        facts: [roles.claims[0]?.text],
      },
    ]);
  });

  it("lends an option of theirs only a fact about it, and never one naming a rival (OWN74, OWN95)", () => {
    // Another city's rent under theirs.
    expect(
      oneOn(
        "Sydney",
        "Rent in Melbourne averages A$650 a week.",
        "Should we open in Sydney or Brisbane?"
      )
    ).toEqual([]);
    // A cat's cost under a yes on a dog.
    expect(
      oneOn(
        "Yes",
        "A cat costs about A$1,200 a year to keep.",
        "Is a dog worth it, yes or no?"
      )
    ).toEqual([]);
    // A rival's fact, in the singular, under theirs (CZ1 through the plural).
    expect(
      oneOn(
        "Project managers",
        "A data engineer takes 52 days to hire.",
        "Should we hire project managers or data engineers first?"
      )
    ).toEqual([]);
    // Brisbane's fact under a yes on Sydney.
    expect(
      oneOn(
        "Yes",
        "Brisbane rents fell 4% this year.",
        "Is Sydney a good place to open a second office?"
      )
    ).toEqual([]);
    // A fact about theirs, worded another way, is lent on the decision layer's clear yes alone:
    // singular for plural, and a yes's subject (sb-fix-1, F14).
    const manager = "A project manager takes 52 days to hire.";
    const managers = "Should we hire project managers or data engineers first?";
    expect(oneOn("Project managers", manager, managers)).toEqual([]);
    expect(
      oneOn(
        "Project managers",
        manager,
        managers,
        new Set([aboutKey("Project managers", manager)])
      )
    ).toHaveLength(1);
    // A yes is lent a fact only on the decision layer's clear yes (OWN95): one shared word lent
    // it before.
    const sydney = "Sydney office rents rose 3% this year.";
    const asked = "Is Sydney a good place to open a second office?";
    expect(oneOn("Yes", sydney, asked)).toEqual([]);
    expect(
      oneOn("Yes", sydney, asked, new Set([aboutKey("Yes", sydney)]))
    ).toHaveLength(1);
  });

  it("reads a verdict or an alternative of theirs set off by a mark, on the decision layer's clear yes, in a ranking and in a pick (OWN75, OWN95)", () => {
    const request = "We have A$40,000 left this year. Should we go premium?";
    const fact = "The premium plan costs A$36,000 a year.";
    // Said by its yes alone only on the decision layer's clear yes that the worker's words give it
    // plainly, and its fact lent only on a clear yes that it bears on their question (OWN95).
    expect(oneOn("Yes, go premium", fact, request)).toEqual([]);
    expect(
      oneOn(
        "Yes, go premium",
        fact,
        request,
        // Keyed by both forms, as said and as the worker wrote it (sb-fix-2).
        new Set([
          choiceKey("Yes", "Yes, go premium"),
          aboutKey("Yes", fact, "choose", "Yes, go premium"),
        ])
      )
    ).toEqual([{ option: "Yes", reason: fact, facts: [fact] }]);
    // A pick given in place of a ranking settles the same way.
    const pick = settled(
      {
        claims: [{ text: fact, evidence: ["r1"] }],
        could_not_check: [],
        pick: { choice: "Yes, there is room", reason: fact, rests_on: [0] },
      },
      {
        request,
        more: [page("r1", fact)],
        about: new Set([
          choiceKey("Yes", "Yes, there is room"),
          aboutKey("Yes", fact, "choose", "Yes, there is room"),
        ]),
      }
    );
    expect(pick?.pick).toMatchObject({ choice: "Yes", reason: fact });
    // Their alternative worded with more after it.
    const roles = settled(
      {
        claims: [
          {
            text: "Project manager roles take 52 days to fill.",
            evidence: ["r2"],
          },
        ],
        could_not_check: [],
        pick: {
          choice: "Project managers, then engineers next year",
          reason: "Hardest to find.",
          rests_on: [0],
        },
      },
      {
        request: "Should I hire project managers or data engineers first?",
        more: [page("r2", "Project manager roles take 52 days to fill.")],
        about: new Set([
          choiceKey(
            "Project managers",
            "Project managers, then engineers next year"
          ),
          aboutKey(
            "Project managers",
            "Project manager roles take 52 days to fill.",
            "choose",
            "Project managers, then engineers next year"
          ),
        ]),
      }
    );
    expect(roles?.pick).toMatchObject({
      choice: "Project managers",
      reason: "Project manager roles take 52 days to fill.",
    });
    // A yes to a question that set alternatives is no choice of theirs.
    expect(
      oneOn(
        "Yes",
        "Project manager roles take 52 days to fill.",
        "Should I hire project managers or data engineers first?"
      )
    ).toEqual([]);
  });

  // The lane's OWN56 scenario: the pages say "dentists" and "veterinary hospitals", never their
  // "dental clinics" or "vet practices". Such a fact is asked about, and lent only on a clear yes.
  it("asks the decision layer about a fact naming their option in no word of its own, and lends it only on a yes (OWN74)", () => {
    const request =
      "Should we sell bookwell to dental clinics or vet practices first?";
    const dentists =
      "Australian dentists run 7,300 surgeries, and 62% of them still take bookings by phone.";
    const vets =
      "Veterinary hospitals in Australia number 3,100, and most already book online through Vetstoria.";
    const report: WorkerReport = {
      claims: [
        { text: dentists, evidence: ["d1"] },
        { text: vets, evidence: ["v1"] },
      ],
      could_not_check: [],
      ranking: {
        items: [
          {
            option: "Dental clinics",
            reason: "62% of the 7,300 surgeries still take bookings by phone.",
            rests_on: [0],
          },
        ],
        skip: {
          option: "Vet practices",
          reason: "Most of the 3,100 already book online through Vetstoria.",
          rests_on: [1],
        },
      },
    };
    expect(factsToAskAbout({ report, request })).toEqual([
      // Each pair carries the side it is asked for and the option as written (sb-fix-2).
      {
        asks: "fact",
        option: "Dental clinics",
        fact: dentists,
        written: "Dental clinics",
        side: "choose",
      },
      {
        asks: "fact",
        option: "Vet practices",
        fact: vets,
        written: "Vet practices",
        side: "set_aside",
      },
    ]);
    const more = [page("d1", dentists), page("v1", vets)];
    // No reading: nothing lent, the item goes.
    expect(settled(report, { request, more })?.ranking).toBeUndefined();
    const read = settled(report, {
      request,
      more,
      about: new Set([
        aboutKey("Dental clinics", dentists),
        aboutKey("Vet practices", vets, "set_aside"),
      ]),
    });
    expect(read?.ranking?.items[0]).toMatchObject({
      option: "Dental clinics",
      reason: "62% of the 7,300 surgeries still take bookings by phone.",
    });
    expect(read?.ranking?.skip?.option).toBe("Vet practices");
  });
});
