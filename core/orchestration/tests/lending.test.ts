/**
 * OWN95: the facts door rebuilt on structure, from every probe of the second attack round on it
 * (each class, not only its example). A fact stands under an option the person named only where it
 * names that option whole, every token kept, as no part of a longer name, and not only where
 * something is set against it; or on the decision layer's clear yes. A yes or a no is lent nothing
 * by code. A choice said by fewer words than the worker wrote stands only on the decision layer's
 * clear yes, and is never read from leading words alone. Made-up places, plans and figures.
 */
import { describe, expect, it } from "vitest";
import { aboutKey, choiceKey, factsToAskAbout } from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { settleCarefully } from "./careful-reader";

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

function reportOf(
  mode: "pick" | "rank",
  option: string,
  facts: readonly string[]
): WorkerReport {
  const claims = facts.map((text, at) => ({
    text,
    evidence: [`r${String(at)}`],
  }));
  const rests_on = facts.map((_, at) => at);
  return mode === "pick"
    ? {
        claims,
        could_not_check: [],
        pick: { choice: option, reason: "Best fit.", rests_on },
      }
    : {
        claims,
        could_not_check: [],
        ranking: { items: [{ option, reason: "Best fit.", rests_on }] },
      };
}

/**
 * A pair the decision layer is asked (sb-fix-2): each carries the option as the worker wrote it and
 * the side it is asked for, choosing it or setting it aside.
 */
function pair(
  asks: "choice" | "fact",
  option: string,
  fact: string,
  written: string = option,
  side: "choose" | "set_aside" = "choose"
) {
  return { asks, option, fact, written, side };
}

/** What is said for one option on these facts, and what the decision layer is asked. */
function run(
  mode: "pick" | "rank",
  option: string,
  facts: readonly string[],
  request: string,
  about?: ReadonlySet<string>
) {
  const report = reportOf(mode, option, facts);
  const lead = settleCarefully({
    report,
    stood: new Set(facts),
    unconfirmed: new Set(),
    evidence: facts.map((text, at) => page(`r${String(at)}`, text)),
    request,
    about,
  });
  return {
    said: mode === "pick" ? lead?.pick : lead?.ranking?.items,
    asked: factsToAskAbout({ report, request }),
  };
}

/**
 * Whether anything of this fact is said under theirs: a pick with it in its reason, or an item with
 * it in its reason or among its facts. An item of theirs may still stand on their own words with a
 * reason that holds no figure of it (OWN4), and a pick nothing backs is unsettled.
 */
function lent(said: ReturnType<typeof run>["said"], fact: string) {
  if (said === undefined || said === "unsettled") return false;
  const told: readonly {
    readonly reason?: string | undefined;
    readonly facts?: readonly string[] | undefined;
  }[] = "choice" in said ? [{ reason: said.reason }] : said;
  return told.some(
    ({ reason, facts }) =>
      (reason ?? "").includes(fact) || (facts ?? []).includes(fact)
  );
}

describe("a fact is lent by code only where it names their option whole (OWN95)", () => {
  it.each([
    [
      "Plan A",
      "Plan B costs $20 a month and includes 10 seats.",
      "Should we take Plan A or Plan B?",
    ],
    [
      "iPhone 16",
      "The iPhone 15 battery lasts 20 hours of video.",
      "Should I get the Pixel 9 or the iPhone 16?",
    ],
    [
      "iPhone 16",
      "iPhone 15 battery lasts 20 hours of video.",
      "Pixel 9 or iPhone 16?",
    ],
    [
      "Model 3",
      "Model Y has a 533 km range.",
      "Model 3 or Model Y for my commute?",
    ],
    [
      "Option 1",
      "Option 2 costs A$9,000 upfront.",
      "Option 1 vs Option 2 for the fitout?",
    ],
    [
      "Series A",
      "Series B rounds averaged US$40 million in 2025.",
      "Should we raise a Series A or keep bootstrapping?",
    ],
  ])(
    "a number or a letter tells options apart: %s never takes %j",
    (option, fact, request) => {
      for (const mode of ["pick", "rank"] as const) {
        const { said } = run(mode, option, [fact], request);
        expect(lent(said, fact)).toBe(false);
      }
    }
  );

  it.each([
    [
      "Notion",
      "Notion Calendar is free for every user.",
      "Should we go with Notion or Coda?",
    ],
    [
      "Sydney",
      "Sydney Olympic Park retail rents average A$420 per square metre.",
      "Should we open in Sydney or Melbourne?",
    ],
    [
      "iPhone 16 Pro",
      "The iPhone 16 Pro Max costs $1,199.",
      "Should I get the iPhone 16 Pro or the Pixel 9 Pro?",
    ],
    [
      "Jordan",
      "Jordan Brands posted A$3 million revenue in 2025.",
      "Should we hire Jordan or Casey as head of sales?",
    ],
    [
      "Madrid",
      "Madrid Río park rents are €18 per square metre.",
      "¿Madrid o Barcelona para la oficina?",
    ],
  ])(
    "a longer name is another thing: %s never takes %j",
    (option, fact, request) => {
      for (const mode of ["pick", "rank"] as const) {
        expect(lent(run(mode, option, [fact], request).said, fact)).toBe(false);
      }
    }
  );

  it("never lends on words scattered through a fact", () => {
    const fact =
      "Project timelines slip when engineering managers leave, in 40% of firms.";
    const { said, asked } = run(
      "rank",
      "Project managers",
      [fact],
      "Should we hire project managers or data engineers first?"
    );
    expect(lent(said, fact)).toBe(false);
    // Not lent by code: only the decision layer's clear yes could lend it.
    expect(asked).toEqual([pair("fact", "Project managers", fact)]);
  });

  it.each([
    [
      "Sydney",
      "Melbourne rents average A$650 a week, lower than Sydney Olympic Park.",
      "Should we open in Sydney rather than Melbourne?",
    ],
    [
      "Sydney",
      "Brisbane rents rose 4% this year.",
      "Sydney, Melbourne or Brisbane for the second office?",
    ],
    ["Plan A", "Plan C costs $5 a month.", "Plan A, Plan B or Plan C?"],
    [
      "Sydney",
      "Brisbane rents rose 4% this year.",
      "Sydney versus Melbourne versus Brisbane?",
    ],
    [
      "Sydney",
      "Melbourne rents fell 4% this year.",
      "Should we open in Sydney instead of Melbourne?",
    ],
  ])(
    "reads every rival by form, and refuses a fact naming one even on a yes: %s, %j",
    (option, fact, request) => {
      const { said, asked } = run("pick", option, [fact], request);
      expect(lent(said, fact)).toBe(false);
      // Never asked about, and refused after a yes as before it.
      expect(asked).toEqual([]);
      expect(
        lent(
          run(
            "pick",
            option,
            [fact],
            request,
            new Set([aboutKey(option, fact)])
          ).said,
          fact
        )
      ).toBe(false);
    }
  );

  it("asks about a fact naming theirs whole too, and lends it only on a clear yes (sb-fix-1, F14)", () => {
    const fact = "A project manager takes 52 days to hire.";
    const request = "Should we hire project managers or data engineers first?";
    const { said, asked } = run("rank", "Project managers", [fact], request);
    expect(lent(said, fact)).toBe(false);
    expect(asked).toEqual([pair("fact", "Project managers", fact)]);
    expect(
      run(
        "rank",
        "Project managers",
        [fact],
        request,
        new Set([aboutKey("Project managers", fact)])
      ).said
    ).toHaveLength(1);
    const engineers =
      "Data engineers take 61 days to hire and earn a median A$165,000.";
    expect(
      run(
        "rank",
        "Data engineer",
        [engineers],
        "Should we hire a project manager or a data engineer first, at our size?",
        new Set([aboutKey("Data engineer", engineers)])
      ).said
    ).toHaveLength(1);
  });

  it("asks about a fact that only sets something against theirs, and lends it only on a clear yes", () => {
    const request = "Should we open in Sydney or Brisbane?";
    for (const fact of [
      "Unlike Sydney, Melbourne rents fell 4% this year.",
      "Melbourne rents are lower than Sydney rents this year.",
      "Rents rose 4% in Melbourne, Sydney aside.",
    ]) {
      const { said, asked } = run("pick", "Sydney", [fact], request);
      expect(said).toBe("unsettled");
      expect(asked).toEqual([pair("fact", "Sydney", fact)]);
      // A clear yes from the decision layer, and no rival in it: lent.
      expect(
        run(
          "pick",
          "Sydney",
          [fact],
          request,
          new Set([aboutKey("Sydney", fact)])
        ).said
      ).toMatchObject({ choice: "Sydney", reason: fact });
    }
  });

  it("asks about a fact naming theirs only in another form where it writes another name", () => {
    const request = "Should we hire data engineers or project managers first?";
    const fact = "A data engineer at Atlassian earns a median A$165,000.";
    const { said, asked } = run("rank", "Data engineers", [fact], request);
    expect(lent(said, fact)).toBe(false);
    expect(asked).toEqual([pair("fact", "Data engineers", fact)]);
  });
});

describe("a yes or a no is lent a fact only on the decision layer's clear yes (OWN95)", () => {
  it.each([
    [
      "A cat is worth adopting, owners say: it costs A$1,200 a year.",
      "Is a dog worth it?",
    ],
    [
      "Unlike Sydney, Brisbane is a good place to open: rents fell 4%.",
      "Is Sydney a good place to open a second office?",
    ],
    ["The iPhone 15 Pro Max costs $1,199.", "Is the iPhone 16 worth buying?"],
    [
      "Sydney office rents rose 3% this year.",
      "Is Sydney a good place to open a second office?",
    ],
  ])(
    "one shared word grants nothing: %j under a yes to %j",
    (fact, request) => {
      for (const mode of ["pick", "rank"] as const) {
        const { said, asked } = run(mode, "Yes", [fact], request);
        expect(lent(said, fact)).toBe(false);
        // Every such fact is asked about, as its yes.
        expect(asked).toEqual([pair("fact", "Yes", fact)]);
      }
    }
  );

  it("lends a fact under a yes once the decision layer reads it as about their question", () => {
    const fact = "Sydney office rents rose 3% this year.";
    const request = "Is Sydney a good place to open a second office?";
    expect(
      run("pick", "Yes", [fact], request, new Set([aboutKey("Yes", fact)])).said
    ).toMatchObject({ choice: "Yes", reason: fact });
  });
});

describe("a choice is never read from leading words alone (OWN95)", () => {
  const request = "We have A$40,000 left this year. Should we go premium?";
  const fact = "The premium plan costs A$36,000 a year.";
  // Keyed by both forms of the option, as said and as the worker wrote it (sb-fix-2).
  const bearsOn = (said: string, written: string = said) =>
    new Set([aboutKey(said, fact, "choose", written)]);

  it.each([
    "No-brainer, upgrade now",
    "No doubt: go premium",
    "No longer worth it",
    "Yes and no, it depends on seats",
  ])("%j gives no yes or no, and nothing is asked of it", (option) => {
    for (const mode of ["pick", "rank"] as const) {
      const { said, asked } = run(
        mode,
        option,
        [fact],
        request,
        new Set([aboutKey("Yes", fact), aboutKey("No", fact)])
      );
      expect(lent(said, fact)).toBe(false);
      expect(Array.isArray(said) ? said : []).toEqual([]);
      expect(asked.filter(({ asks }) => asks === "choice")).toEqual([]);
    }
  });

  it("says a yes set off by a mark only on the decision layer's clear yes that it is plain", () => {
    const option = "Yes, but only if you cut two seats";
    const { said, asked } = run(
      "pick",
      option,
      [fact],
      request,
      bearsOn("Yes", option)
    );
    expect(said).toBe("unsettled");
    expect(asked).toEqual([
      pair("choice", "Yes", option, option),
      pair("fact", "Yes", fact, option),
    ]);
    const plain = "Yes, go premium";
    expect(
      run(
        "pick",
        plain,
        [fact],
        request,
        new Set([...bearsOn("Yes", plain), choiceKey("Yes", plain)])
      ).said
    ).toMatchObject({ choice: "Yes", reason: fact });
    expect(
      run(
        "rank",
        plain,
        [fact],
        request,
        new Set([...bearsOn("Yes", plain), choiceKey("Yes", plain)])
      ).said
    ).toEqual([{ option: "Yes", reason: "Best fit.", facts: [fact] }]);
  });

  it("never says a leading alternative without a mark, or whose rest names another of theirs", () => {
    const sydney = "Sydney office rents rose 3% this year.";
    for (const option of [
      "Sydney loses to Melbourne on rent",
      "Sydney, though Melbourne is close",
    ]) {
      expect(
        run(
          "pick",
          option,
          [sydney],
          "Sydney or Melbourne for the office?",
          new Set([choiceKey("Sydney", option), aboutKey("Sydney", sydney)])
        ).said
      ).toBe("unsettled");
    }
  });

  it("reads no yes or no where a later question sets an alternative", () => {
    const { said, asked } = run(
      "pick",
      "No, not yet",
      [fact],
      "Should we go premium? Or stay on basic?",
      new Set([aboutKey("No", fact), choiceKey("No", "No, not yet")])
    );
    expect(said).toBe("unsettled");
    // No choice of theirs: since sb-fix-2 an option of the worker's own is asked about too, as
    // written, and lent nothing without that very pair's yes.
    expect(asked).toEqual([pair("fact", "No, not yet", fact)]);
  });

  it("asks each choice and each fact once, choices first", () => {
    const report: WorkerReport = {
      claims: [{ text: fact, evidence: ["r0"] }],
      could_not_check: [],
      ranking: {
        items: [
          { option: "Yes, go premium", reason: "x", rests_on: [0, 0] },
          { option: "Yes, go premium", reason: "x", rests_on: [0] },
        ],
      },
    };
    expect(factsToAskAbout({ report, request })).toEqual([
      pair("choice", "Yes", "Yes, go premium", "Yes, go premium"),
      pair("fact", "Yes", fact, "Yes, go premium"),
    ]);
  });
});

describe("the third check on the facts door (sb-fix-1)", () => {
  it.each([
    [
      "Sydney",
      "Brisbane beats Sydney on rent by 20%.",
      "Should we open in Sydney or Brisbane?",
    ],
    [
      "Sydney",
      "Sydney rents are 30% above Perth.",
      "Should we open in Sydney or Brisbane?",
    ],
    [
      "York",
      "New York office rents average US$90 a square foot.",
      "Should we open in York or Leeds?",
    ],
    [
      "Sydney",
      "Melbourne beats Sydney on rent by 20%.",
      "Help me choose between Sydney and Melbourne for the office.",
    ],
    [
      "Sydney",
      "Sydney rents are 20% above Perth's.",
      "Compare Sydney, Melbourne and Perth for the office",
    ],
    [
      "Jordan",
      "Jordan grew exports 12% last year.",
      "Should we hire Jordan or Priya?",
    ],
    [
      "Sydney",
      "Sydney is not a cheap place to lease: rents rose 30%.",
      "Should we open in Sydney or Brisbane?",
    ],
  ])(
    "a choice of theirs written as they wrote it leans on the decision layer alone (F11, F14): %s, %j",
    (option, fact, request) => {
      for (const mode of ["pick", "rank"] as const) {
        const { said, asked } = run(mode, option, [fact], request);
        expect(lent(said, fact)).toBe(false);
        // Asked where it names no rival, and lent only on a clear yes.
        for (const each of asked) {
          expect(each).toEqual(pair("fact", option, fact));
        }
      }
    }
  );

  it.each([
    [
      "Sydney",
      "Brisbane beats Sydney on rent by 20%.",
      "Should we open in Sydney or Brisbane?",
    ],
    [
      "Sydney",
      "Melbourne beats Sydney on rent by 20%.",
      "Help me choose between Sydney and Melbourne for the office.",
    ],
    [
      "Sydney",
      "Melbourne beats Sydney on rent by 20%.",
      "Sydney/Melbourne: where should the office go?",
    ],
    [
      "Plan A",
      "Plan A costs $20 more than Plan C.",
      "Plan A or Plan B? Or maybe Plan C?",
    ],
    [
      "Sydney",
      "Sydney rents are 20% above Melbourne's.",
      "Is it better to open in either Sydney or Melbourne",
    ],
  ])(
    "reads a rival in every form a request sets one, and refuses its fact even on a yes (F12): %s, %j",
    (option, fact, request) => {
      for (const mode of ["pick", "rank"] as const) {
        const { said, asked } = run(
          mode,
          option,
          [fact],
          request,
          new Set([aboutKey(option, fact)])
        );
        expect(lent(said, fact)).toBe(false);
        expect(asked).toEqual([]);
      }
    }
  );

  it.each([
    ["Series A", "Pre-Series A rounds averaged US$2 million in 2025."],
    ["Series A", "Series A-2 rounds averaged US$40 million."],
    ["Sydney", "Non-Sydney offices cost 30% less to lease."],
    ["Sydney", "Western Sydney rents fell 4% this year."],
    ["York", "New York office rents average US$90 a square foot."],
    ["Guinea", "Equatorial Guinea's GDP grew 3% in 2024."],
    ["C", "C++ developers earn US$150,000 on average."],
    ["C", "C# jobs grew 20% last year."],
    ["Plan B", "Plan B+ costs $30 a month."],
    ["Plan B", "Plan B 2 costs $30 a month."],
    ["Galaxy S24", "The Galaxy S24+ has a 4,900 mAh battery."],
    ["Sydney", "Sydney ACT office rents rose 30%."],
    ["मुंबई", "नवी मुंबई में किराया 4% गिरा।"],
    ["北京", "北京 大兴 机场 的 租金 下降 了 4%"],
  ])(
    "an option of the worker's own is named by code only where it stands apart, and asked otherwise (F12): %s, %j",
    (option, fact) => {
      const request = "Which one should we go with?";
      for (const mode of ["pick", "rank"] as const) {
        const { said, asked } = run(mode, option, [fact], request);
        expect(lent(said, fact)).toBe(false);
        expect(asked).toEqual([pair("fact", option, fact)]);
      }
      // On the decision layer's clear yes that it is about that very option, it is lent.
      expect(
        lent(
          run(
            "pick",
            option,
            [fact],
            request,
            new Set([aboutKey(option, fact)])
          ).said,
          fact
        )
      ).toBe(true);
    }
  );

  // sb-fix-2 (the fourth check's high on the worker's own options): code reading a fact as naming
  // an option whole no longer grants it; the fact is asked, and lent on the clear yes alone.
  it("asks about a fact naming an option of the worker's own whole, and lends it only on a clear yes", () => {
    for (const [option, fact] of [
      ["Plan B", "Plan B costs $20 a month and includes 10 seats."],
      ["Plan B", "Plan B's price is $20 a month."],
      ["Sydney", "In Sydney, office rents rose 3% this year."],
      ["Galaxy S24", "The Galaxy S24 has a 4,000 mAh battery."],
    ] as const) {
      const request = "Which one should we go with?";
      const { said, asked } = run("pick", option, [fact], request);
      expect(lent(said, fact)).toBe(false);
      expect(asked).toEqual([pair("fact", option, fact)]);
      expect(
        lent(
          run(
            "pick",
            option,
            [fact],
            request,
            new Set([aboutKey(option, fact)])
          ).said,
          fact
        )
      ).toBe(true);
    }
  });

  it.each([
    [
      "Not Plan B",
      "Plan B costs $10 a month and includes 10 seats.",
      "Should we take Plan A or Plan B?",
    ],
    [
      "Not Sydney",
      "Sydney rents fell 4% this year.",
      "Should we open in Sydney or Brisbane?",
    ],
    [
      "All but Sydney",
      "Sydney rents fell 4% this year.",
      "Which of Sydney, Melbourne or Brisbane should we open in?",
    ],
  ])(
    "a negated option takes no fact of what it negates, even on a yes (F13): %s",
    (option, fact, request) => {
      for (const mode of ["pick", "rank"] as const) {
        const { said } = run(
          mode,
          option,
          [fact],
          request,
          new Set([aboutKey(option, fact)])
        );
        expect(lent(said, fact)).toBe(false);
      }
    }
  );

  it("lends one fact to neither a yes nor a no where the decision layer lent it to both (F14)", () => {
    const request = "We have A$40,000 left. Should we go premium?";
    const fact = "Premium cut churn 40% for teams our size.";
    const report: WorkerReport = {
      claims: [{ text: fact, evidence: ["r0"] }],
      could_not_check: [],
      ranking: {
        items: [
          { option: "Yes, go premium", reason: "Best fit.", rests_on: [0] },
          {
            option: "No, stay on basic",
            reason: "Saves money.",
            rests_on: [0],
          },
        ],
      },
    };
    const about = new Set([
      choiceKey("Yes", "Yes, go premium"),
      choiceKey("No", "No, stay on basic"),
      aboutKey("Yes", fact, "choose", "Yes, go premium"),
      aboutKey("No", fact, "choose", "No, stay on basic"),
    ]);
    const lead = settleCarefully({
      report,
      stood: new Set([fact]),
      unconfirmed: new Set(),
      evidence: [page("r0", fact)],
      request,
      about,
    });
    for (const item of lead?.ranking?.items ?? []) {
      expect("facts" in item ? item.facts : []).not.toContain(fact);
    }
    // Lent to the yes alone, it stands under the yes.
    const one = settleCarefully({
      report,
      stood: new Set([fact]),
      unconfirmed: new Set(),
      evidence: [page("r0", fact)],
      request,
      about: new Set([
        choiceKey("Yes", "Yes, go premium"),
        choiceKey("No", "No, stay on basic"),
        aboutKey("Yes", fact, "choose", "Yes, go premium"),
      ]),
    });
    expect(one?.ranking?.items[0]).toMatchObject({
      option: "Yes",
      facts: [fact],
    });
  });
});
