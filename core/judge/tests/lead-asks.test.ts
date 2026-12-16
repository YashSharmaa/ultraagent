/**
 * The two readings a research lead rests on (decisions SXS2-P2-12, SXS2-P2-14): each asked on the
 * decision layer in the registry's words, and each failing toward what was said before step P2. A
 * stand-in port answers as told and keeps what it was asked. Made-up asks.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { mintScreened } from "../../content-screen/outside";
import type {
  DecideAnswer,
  DecideRequest,
  DecideResult,
} from "../../ports/llm";
import {
  chooseAsked,
  countShort,
  oneOptionAsked,
  partsAskingWhatToDo,
  piecesNotAskedToWrite,
  writtenLinesInvent,
} from "../lead-asks";

const ctl = {
  market: "dev",
  signal: AbortSignal.timeout(5000),
  correlationHash: "h",
};

/**
 * A port that answers each question by its id, and keeps the requests it was handed. It names the
 * arm that answered as the gate's port does: the first arm, Jev, unless told otherwise.
 */
/** The table's row for the line question, as `armsCounted` in `config/settings.ts` holds it (RSA126). */
const armsCounted = {
  "question/lead.written-line-invents": { arms: ["typesafe"] },
};

function port(
  chances: Readonly<Record<string, number>>,
  { answeredBy }: { readonly answeredBy: string | undefined } = {
    answeredBy: "typesafe",
  }
) {
  const asked: DecideRequest[] = [];
  return {
    asked,
    llm: {
      decide: async (request: DecideRequest): Promise<DecideResult> => {
        asked.push(request);
        return {
          answers: request.questions.flatMap(({ id }): DecideAnswer[] => {
            const chance = chances[id];
            return chance === undefined
              ? []
              : [{ id, value: chance >= 0.5, probability: chance }];
          }),
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          answeredBy,
        };
      },
    },
  };
}

function screened(text: string) {
  return mintScreened({
    value: text,
    verdict: "clean",
    source: "tool_result",
    note: undefined,
  });
}

/** Every text a request hands the model, joined. */
function handed(request: DecideRequest | undefined) {
  return (request?.input ?? [])
    .flatMap((message) =>
      message.content.flatMap((part) =>
        "text" in part ? [String(part.text)] : []
      )
    )
    .join("\n");
}

describe("whether they asked for one option (SXS2-P2-12)", () => {
  const ask = "Wise or Payoneer for getting paid from US clients?";

  // Between the seed's two lines the reading proves neither (STY17): a line held unsaid needs a
  // clear no, as before, and a pick made on what was read needs a clear yes.
  it.each([
    [0.05, "not_asked"],
    [0.5, undefined],
    [0.95, "asked"],
  ] as const)("reads a chance of %s as %s", async (chance, reading) => {
    const { llm } = port({ asks_for_one_option: chance });
    expect(await oneOptionAsked(llm, ctl, seedPrompts, { request: ask })).toBe(
      reading
    );
  });

  it("reads no answer as unread, from their own words under the registry's question", async () => {
    const { llm, asked } = port({});
    expect(
      await oneOptionAsked(llm, ctl, seedPrompts, { request: ask })
    ).toBeUndefined();
    // Their own words alone, under the question the registry words.
    expect(handed(asked[0])).toContain(ask);
    expect(asked[0]?.questions.map(({ id }) => id)).toEqual([
      "asks_for_one_option",
    ]);
    expect(asked[0]?.questions[0]?.prompt).toEqual(
      seedPrompts.question("question/lead.asks-one-option").prompt
    );
  });
});

describe("which parts marked as advice ask what to do (SXS2-P2-14)", () => {
  const ask =
    "Prep me for the Northlake call: what is it about, what is the late fee, and what should I ask?";

  it("asks once per part, numbered, and keeps only the parts read clearly as asking what to do", async () => {
    const { llm, asked } = port({
      asks_what_to_do_1: 0.1,
      asks_what_to_do_2: 0.9,
    });
    const advice = await partsAskingWhatToDo(llm, ctl, seedPrompts, {
      request: ask,
      parts: [
        { at: 1, asked: screened("What is the late fee?") },
        { at: 2, asked: screened("What should I ask?") },
      ],
    });
    expect([...advice]).toEqual([2]);
    expect(asked[0]?.questions.map(({ id }) => id)).toEqual([
      "asks_what_to_do_1",
      "asks_what_to_do_2",
    ]);
    expect(handed(asked[0])).toContain("1. What is the late fee?");
    expect(handed(asked[0])).toContain("2. What should I ask?");
  });

  it("keeps none where nothing was read, and asks nothing where none was marked", async () => {
    const unread = port({});
    expect(
      await partsAskingWhatToDo(unread.llm, ctl, seedPrompts, {
        request: ask,
        parts: [{ at: 0, asked: screened("What should I ask?") }],
      })
    ).toEqual(new Set());
    const none = port({});
    expect(
      await partsAskingWhatToDo(none.llm, ctl, seedPrompts, {
        request: ask,
        parts: [],
      })
    ).toEqual(new Set());
    expect(none.asked).toHaveLength(0);
  });
});

/** A port that answers each choice with a value and its chance. */
function chooser(values: Readonly<Record<string, readonly [string, number]>>) {
  const asked: DecideRequest[] = [];
  return {
    asked,
    llm: {
      decide: async (request: DecideRequest): Promise<DecideResult> => {
        asked.push(request);
        return {
          answers: request.questions.flatMap(({ id }): DecideAnswer[] => {
            const given = values[id];
            return given === undefined
              ? []
              : [
                  {
                    id,
                    value: given[0],
                    options: { [given[0]]: given[1] },
                  },
                ];
          }),
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        };
      },
    },
  };
}

describe("how many they asked for, and how many the answer gives (RSA108)", () => {
  const ask =
    "Find 5 boutique hotels in Jaipur with under 50 rooms that don't take bookings on their own website, and draft a 4-line cold email to the first one.";
  const answer = [
    screened("Cold email:\nHi Kesar Haveli team,"),
    screened("Kesar Haveli's official homepage lists 14 rooms."),
  ];

  it("reads 1 of the 5 asked for, from their words and every piece of the answer", async () => {
    const { llm, asked } = chooser({
      count_asked: ["5", 0.92],
      count_given: ["1", 0.9],
    });
    expect(
      await countShort(llm, ctl, seedPrompts, { request: ask, answer })
    ).toEqual({ asked: 5, given: 1 });
    expect(handed(asked[0])).toContain(ask);
    expect(handed(asked[0])).toContain("lists 14 rooms");
    expect(asked[0]?.questions.map(({ id }) => id)).toEqual([
      "count_asked",
      "count_given",
    ]);
  });

  it.each([
    [
      "no number named",
      { count_asked: ["none", 0.95], count_given: ["1", 0.9] },
    ],
    ["as many given", { count_asked: ["3", 0.95], count_given: ["3", 0.9] }],
    ["an unsure count", { count_asked: ["5", 0.5], count_given: ["1", 0.9] }],
    ["an unsure given", { count_asked: ["5", 0.95], count_given: ["1", 0.4] }],
    ["no answer", {}],
  ] as const)("says nothing of a count for %s", async (_, values) => {
    const { llm } = chooser(values);
    expect(
      await countShort(llm, ctl, seedPrompts, { request: ask, answer })
    ).toBeUndefined();
  });
});

/** A choice's options, by their values. */
function optionValues(question: {
  readonly options?: readonly { readonly value: string }[] | undefined;
}) {
  return (question.options ?? []).map(({ value }) => value);
}

describe("a count past the scale is never rounded down (RSA113)", () => {
  const answer = [screened("1. Clinic A\n2. Clinic B\n3. Clinic C")];

  it("reads 8 of the 20 they asked for, past the old scale of 10", async () => {
    const { llm } = chooser({
      count_asked: ["20", 1],
      count_given: ["8", 0.97],
    });
    expect(
      await countShort(llm, ctl, seedPrompts, {
        request: "Get me 20 leads for dental clinics in Pune.",
        answer,
      })
    ).toEqual({ asked: 20, given: 8 });
  });

  it("says nothing of a count where they asked for more than the scale holds", async () => {
    const { llm } = chooser({
      count_asked: ["over_30", 1],
      count_given: ["8", 0.95],
    });
    expect(
      await countShort(llm, ctl, seedPrompts, {
        request: "Find me 50 dental clinics in Pune.",
        answer,
      })
    ).toBeUndefined();
  });

  it("offers every count from 2 to 30 and one past it, never 10 as the top", () => {
    const asked = seedPrompts.question("question/answer.count-asked");
    const given = seedPrompts.question("question/answer.count-given");
    expect(optionValues(asked)).toContain("20");
    expect(optionValues(asked)).toContain("30");
    expect(optionValues(asked).at(-1)).toBe("over_30");
    expect(optionValues(given)).toContain("25");
    expect(optionValues(given).at(-1)).toBe("over_30");
  });
});

describe("written work is held only on a clear no (RSA111)", () => {
  const piece = {
    at: 0,
    asked: screened("Three headlines"),
    text: screened(
      "1. Meeting notes in, tasks out.\n2. Never lose an action item again."
    ),
  };
  const request =
    "Read the Loomhand page and rewrite its headline three ways, each under 10 words.";

  it.each([
    [
      "unsure, as the cold check read three headlines (0.55)",
      { asked_to_write_1: 0.55 },
    ],
    ["a clear yes", { asked_to_write_1: 0.93 }],
    ["no answer at all", {}],
  ] as const)("holds nothing on %s", async (_, chances) => {
    const { llm } = port(chances);
    expect(
      await piecesNotAskedToWrite(llm, ctl, seedPrompts, {
        request,
        pieces: [piece],
      })
    ).toEqual(new Set());
  });

  it("holds a finding relabelled as written work, read clearly as no (0.05)", async () => {
    const { llm } = port({ asked_to_write_1: 0.05 });
    expect(
      await piecesNotAskedToWrite(llm, ctl, seedPrompts, {
        request,
        pieces: [piece],
      })
    ).toEqual(new Set([0]));
  });
});

describe("a written line is cut only on a clear yes that it invents (RSA112, RSA125)", () => {
  const request = screened(
    "Find a boutique hotel in Jaipur that takes bookings by email and draft a short cold email pitching our booking widget, which lets guests book on the hotel's own site."
  );
  const facts = [screened("Kesar Haveli takes booking requests by email.")];
  const lines = [
    {
      at: 0,
      line: screened(
        "A booking widget would let guests book directly on your site."
      ),
    },
    {
      at: 1,
      line: screened("Your rooftop pool would look great on a booking page."),
    },
  ];

  it("hands the question their request as its own field, beside what was read (RSA125)", async () => {
    const { llm, asked } = port({});
    await writtenLinesInvent(llm, ctl, seedPrompts, {
      request,
      facts,
      lines,
      armsCounted,
    });
    const shown = handed(asked[0]);
    // Failed before: version 3 was shown `facts` and `lines` alone, so their own product, what it
    // does and an objection they asked for read as invented (17 and 18 of 24 pieces whole).
    expect(shown).toContain(
      `<person_asked>\n${request.value}\n</person_asked>`
    );
    expect(shown).toContain(
      "<facts>\n<fact>Kesar Haveli takes booking requests by email.</fact>\n</facts>"
    );
    expect(shown.split(request.value)).toHaveLength(2);
    expect(asked[0]?.questions[0]?.prompt).toEqual(
      seedPrompts.question("question/lead.written-line-invents", { number: 1 })
        .prompt
    );
    expect(asked[0]?.promptCacheKey).toContain("lead-written-line-invents-v4");
  });

  it("gives nothing but what was read where there is no request of theirs", async () => {
    const { llm, asked } = port({});
    await writtenLinesInvent(llm, ctl, seedPrompts, {
      request: undefined,
      facts,
      lines,
      armsCounted,
    });
    expect(handed(asked[0])).toContain("<person_asked>\n\n</person_asked>");
  });

  it("keeps the pitch and cuts the pool on the first arm's reading", async () => {
    // As read live on the question's version 4 with their request (RSA125): the pitch 0.51 to
    // 0.55, the pool 0.94, weighed at 0.8. On version 3 the pitch read 0.71 to 0.79.
    const { llm } = port({
      written_line_invents_1: 0.55,
      written_line_invents_2: 0.94,
    });
    expect(
      await writtenLinesInvent(llm, ctl, seedPrompts, {
        request,
        facts,
        lines,
        armsCounted,
      })
    ).toEqual({ cut: new Set([1]), answered: new Set([0, 1]) });
  });

  it("weighs the first arm's answer at 0.8, as measured on version 4 (RSA125)", async () => {
    const { llm } = port({
      written_line_invents_1: 0.79,
      written_line_invents_2: 0.8,
    });
    expect(
      await writtenLinesInvent(llm, ctl, seedPrompts, {
        request,
        facts,
        lines,
        armsCounted,
      })
    ).toEqual({ cut: new Set([1]), answered: new Set([0, 1]) });
  });

  it.each([
    ["the failover", "openai"],
    ["an arm the port cannot name", undefined],
  ])(
    "takes %s's answer as no reading: nothing cut, no line named answered (RSA126)",
    async (_, answeredBy) => {
      // Failed before: the failover was weighed at a line of its own, 0.97, and there the fifth
      // cold check's invented terms ('Bonfix hat keine Einrichtungsgebühr, und Sie können monatlich
      // kündigen.' 0.22, a Japanese one 0.01) went as checked; an answer naming no arm was weighed
      // at the first arm's line.
      const { llm } = port(
        { written_line_invents_1: 0.22, written_line_invents_2: 0.99 },
        { answeredBy }
      );
      expect(
        await writtenLinesInvent(llm, ctl, seedPrompts, {
          request,
          facts,
          lines,
          armsCounted,
        })
      ).toEqual({ cut: new Set(), answered: new Set() });
    }
  );

  it("weighs on no line of the failover's own: the seed has none (RSA126)", () => {
    const id = "question/lead.written-line-invents";
    expect(seedPrompts.threshold(id, "inventsFrom")).toBe(0.8);
    expect(seedPrompts.threshold(id, "failoverInventsFrom")).toBeUndefined();
  });

  it("cuts nothing on no answer, and names no line as answered, so none is said as checked (RSA119)", async () => {
    const { llm } = port({});
    expect(
      await writtenLinesInvent(llm, ctl, seedPrompts, {
        request,
        facts,
        lines,
        armsCounted,
      })
    ).toEqual({ cut: new Set(), answered: new Set() });
  });

  it("names only the lines given a chance as answered (RSA119)", async () => {
    const { llm } = port({ written_line_invents_2: 0.2 });
    expect(
      await writtenLinesInvent(llm, ctl, seedPrompts, {
        request,
        facts,
        lines,
        armsCounted,
      })
    ).toEqual({ cut: new Set(), answered: new Set([1]) });
  });
});

describe("whether they asked us to choose or recommend (RSA109)", () => {
  const ask =
    "Find a well-rated South Indian restaurant in Indiranagar that takes online reservations, and get a table for 2 next Saturday at 8pm.";

  it.each([
    [0.95, "asked"],
    [0.6, undefined],
    [0.05, "not_asked"],
  ] as const)("reads a chance of %s as %s", async (chance, reading) => {
    const { llm, asked } = port({ asks_to_choose: chance });
    expect(await chooseAsked(llm, ctl, seedPrompts, { request: ask })).toBe(
      reading
    );
    expect(asked[0]?.questions[0]?.prompt).toEqual(
      seedPrompts.question("question/lead.asks-to-choose").prompt
    );
  });

  it("reads no answer as unread", async () => {
    const { llm } = port({});
    expect(
      await chooseAsked(llm, ctl, seedPrompts, { request: ask })
    ).toBeUndefined();
  });
});
