/**
 * Whom a count of who went quiet includes (decisions QCN50 to QCN53): people they wrote to, anyone
 * who wrote (the count as it was), or everything, lists and machines too, said as what they are.
 * On a made-up mailbox of two-way people, two cold first-time senders, a seller's program and a
 * newsletter, the rows, their order, the counts and the read line agree under each scope; and an
 * answer to the question is read in code where it is a tap, a number, an ordinal or a choice's own
 * words. Every person, company and address here is invented, on example domains.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { taskCopySchema } from "../../control-plane/types";
import type { MailMessageSummary } from "../../ports/mail";
import { dayOnTheirClock, readLine, rosterLine } from "../lines";
import { mailRowOf } from "../normalize";
import { listedOf, rosterOf } from "../roster";
import type { RosterRow } from "../roster";
import {
  quietAnswerReading,
  quietAskReading,
  quietPickIn,
  quietPickOf,
  quietScopes,
  quietWordsIn,
} from "../scope";
import type { QuietScope } from "../scope";

const copy = taskCopySchema.parse({});
const day = 86_400_000;
const now = Date.UTC(2026, 11, 4, 12);
const own = "sam@home.example";
const liveFrom = now - 91 * day;
const quietBefore = now - 7 * day;
const sayDay = (at: number) => dayOnTheirClock(at, "Australia/Sydney", "au");

function mailbox() {
  let next = 0;
  const message = (input: {
    readonly daysAgo: number;
    readonly from: string;
    readonly to: string;
    readonly thread: string;
    readonly listed?: boolean;
    readonly automated?: boolean;
  }): MailMessageSummary => {
    next += 1;
    return {
      id: `s${String(next)}`,
      threadId: input.thread,
      from: input.from,
      to: input.to,
      subject: undefined,
      date: new Date(now - input.daysAgo * day).toUTCString(),
      messageId: undefined,
      snippet: "",
      labels: [],
      listed: input.listed,
      automated: input.automated,
    };
  };
  const inbox = [
    // Asha wrote last, 30 days ago, after a reply: owed a reply, in touch.
    message({
      daysAgo: 40,
      from: "Asha Iyer <asha@delta.example>",
      to: own,
      thread: "a",
    }),
    message({
      daysAgo: 30,
      from: "Asha Iyer <asha@delta.example>",
      to: own,
      thread: "a",
    }),
    // Ben answered once; the person wrote last, 20 days ago.
    message({
      daysAgo: 49,
      from: "Ben Ode <ben@echo.example>",
      to: own,
      thread: "b",
    }),
    // Cleo is still writing this week.
    message({
      daysAgo: 5,
      from: "Cleo Park <cleo@fox.example>",
      to: own,
      thread: "c",
    }),
    // Two cold first-time senders, people by their headers, never written to.
    message({
      daysAgo: 25,
      from: "Dev Rao <dev@cold.example>",
      to: own,
      thread: "d",
    }),
    message({
      daysAgo: 15,
      from: "Esha Lal <esha@recruit.example>",
      to: own,
      thread: "e",
    }),
    // A seller's program, and a newsletter, each twice.
    message({
      daysAgo: 12,
      from: "Deals <offers@shop.example>",
      to: own,
      thread: "s1",
      automated: true,
    }),
    message({
      daysAgo: 10,
      from: "Deals <offers@shop.example>",
      to: own,
      thread: "s2",
      automated: true,
    }),
    message({
      daysAgo: 20,
      from: "Weekly <news@letters.example>",
      to: own,
      thread: "n1",
      listed: true,
    }),
    message({
      daysAgo: 13,
      from: "Weekly <news@letters.example>",
      to: own,
      thread: "n2",
      listed: true,
    }),
  ];
  const sent = [
    message({
      daysAgo: 39,
      from: own,
      to: "Asha Iyer <asha@delta.example>",
      thread: "a",
    }),
    message({
      daysAgo: 50,
      from: own,
      to: "Ben Ode <ben@echo.example>",
      thread: "b",
    }),
    message({
      daysAgo: 20,
      from: own,
      to: "Ben Ode <ben@echo.example>",
      thread: "b",
    }),
    message({
      daysAgo: 4,
      from: own,
      to: "Cleo Park <cleo@fox.example>",
      thread: "c",
    }),
  ];
  return [
    ...sent.flatMap((one) => mailRowOf(one, "sent") ?? []),
    ...inbox.flatMap((one) => mailRowOf(one, "inbox") ?? []),
  ];
}

function counted(scope: QuietScope | undefined) {
  const roster = rosterOf({
    mail: mailbox(),
    own: [own],
    liveFrom,
    quietBefore,
    group: "person",
    scope,
  });
  const listing = listedOf(roster.rows, {
    most: 10,
    split: undefined,
    quietBefore,
  });
  const line = readLine({
    read: {
      source: "mail",
      account: "Gmail",
      counts: { wrote: roster.totals.sent, came: roster.totals.received },
      reach: { from: liveFrom, until: now },
      complete: true,
      leftOut: roster.leftOut,
      quiet: { ...roster.quiet, days: 7 },
      scope,
    },
    words: copy.recordsRead,
    day: sayDay,
    today: sayDay(now),
    now,
  });
  return { roster, listed: listing.listed.map(({ key }) => key), line };
}

const keys = (rows: readonly RosterRow[]) => rows.map(({ key }) => key);

describe("whom a count of who went quiet includes (QCN52)", () => {
  it("counts anyone who wrote, as before, where no scope or `anyone` was kept", () => {
    const before = counted(undefined);
    const anyone = counted("anyone");
    expect(keys(anyone.roster.rows)).toEqual(keys(before.roster.rows));
    expect(anyone.roster.quiet).toEqual(before.roster.quiet);
    expect(keys(anyone.roster.rows)).toEqual([
      "asha@delta.example",
      "ben@echo.example",
      "cleo@fox.example",
      "esha@recruit.example",
      "dev@cold.example",
    ]);
    expect(anyone.roster.quiet).toEqual({
      owed: 3,
      unanswered: 1,
      firstTime: 2,
    });
    expect(anyone.roster.leftOut).toMatchObject({ one_way: 1, lists: 1 });
    expect(anyone.listed).toEqual([
      "asha@delta.example",
      "ben@echo.example",
      "esha@recruit.example",
      "dev@cold.example",
    ]);
    // A count with no scope kept says nothing of one; `anyone` says which and how to widen it.
    expect(before.line).not.toContain("is counted");
    expect(anyone.line).toContain(
      "3 wrote to you and have no answer from you (2 of them you have never written to)"
    );
    expect(anyone.line).toContain(copy.recordsRead.scopeAnyone);
  });

  it("keeps only people they wrote to under `in_touch`: the cold senders out, counted as left out", () => {
    const { roster, listed, line } = counted("in_touch");
    expect(keys(roster.rows)).toEqual([
      "asha@delta.example",
      "ben@echo.example",
      "cleo@fox.example",
    ]);
    expect(roster.quiet).toEqual({ owed: 1, unanswered: 1, firstTime: 0 });
    expect(roster.leftOut).toMatchObject({
      first_time: 2,
      one_way: 1,
      lists: 1,
    });
    expect(listed).toEqual(["asha@delta.example", "ben@echo.example"]);
    // The line's counts are the list's, and it says what was left out and how to add it.
    expect(line).toContain(
      "Gone quiet for 7 days or more: 1 wrote to you and have no answer from you and 1 have not answered your last mail."
    );
    expect(line).not.toContain("never written to)");
    expect(line).toContain(
      "Left out: 2 who wrote to you and you never wrote to, 1 notices and automated senders and 1 lists and newsletters."
    );
    expect(line.endsWith(copy.recordsRead.scopeInTouch)).toBe(true);
  });

  it("lists lists and machines too under `everything`, after every person, each said as what it is", () => {
    const { roster, listed, line } = counted("everything");
    expect(keys(roster.rows)).toEqual([
      "asha@delta.example",
      "ben@echo.example",
      "cleo@fox.example",
      "esha@recruit.example",
      "dev@cold.example",
      "offers@shop.example",
      "news@letters.example",
    ]);
    const senders = roster.rows.filter((row) => row.sender !== undefined);
    expect(
      senders.map(({ key, sender, firstTime }) => ({ key, sender, firstTime }))
    ).toEqual([
      { key: "offers@shop.example", sender: "automated", firstTime: undefined },
      { key: "news@letters.example", sender: "list", firstTime: undefined },
    ]);
    expect(roster.quiet).toEqual({
      owed: 3,
      unanswered: 1,
      firstTime: 2,
      senders: 2,
    });
    expect(roster.leftOut).toMatchObject({ one_way: 0, lists: 0 });
    expect(listed).toEqual([
      "asha@delta.example",
      "ben@echo.example",
      "esha@recruit.example",
      "dev@cold.example",
      "offers@shop.example",
      "news@letters.example",
    ]);
    expect(line).toContain(
      "2 lists, newsletters and automated senders have no answer from you"
    );
    expect(line).not.toContain("Left out:");
    expect(line.endsWith(copy.recordsRead.scopeEverything)).toBe(true);
    // Each is said as what it is in its own line, never as a person.
    const lineOf = (key: string) => {
      const row = roster.rows.find((one) => one.key === key);
      if (row === undefined) throw new Error(`No row for ${key}.`);
      return rosterLine({
        row,
        words: copy.recordsRow,
        name: row.name,
        address: key,
        day: sayDay,
        liveFrom,
      });
    };
    expect(lineOf("news@letters.example")).toContain(": a list or newsletter;");
    expect(lineOf("offers@shop.example")).toContain(": an automated sender;");
    expect(lineOf("asha@delta.example")).not.toMatch(/newsletter|automated/u);
  });

  it("still hands back the lists and machines under `everything` where more people wrote than the rows it hands back (QCN72)", () => {
    // Eighty more first-time senders, each one mail 8 to 87 days back: more people than the most a
    // read hands back, all of them sorted before any list or machine.
    const crowd = Array.from({ length: 80 }, (_, at) =>
      mailRowOf(
        {
          id: `f${String(at)}`,
          threadId: `f${String(at)}`,
          from: `Friend ${String(at)} <friend${String(at)}@mail.example>`,
          to: own,
          subject: undefined,
          date: new Date(now - (8 + at) * day).toUTCString(),
          messageId: undefined,
          snippet: "",
          labels: [],
        },
        "inbox"
      )
    ).flatMap((row) => row ?? []);
    const roster = rosterOf({
      mail: [...mailbox(), ...crowd],
      own: [own],
      liveFrom,
      quietBefore,
      group: "person",
      scope: "everything",
    });
    expect(roster.rows).toHaveLength(60);
    const senderKeys = roster.rows
      .filter((row) => row.sender !== undefined)
      .map(({ key }) => key);
    expect(senderKeys).toEqual(["offers@shop.example", "news@letters.example"]);
    // Still after every person handed back, and every person they wrote to still among them.
    const firstSender = roster.rows.findIndex(
      (row) => row.sender !== undefined
    );
    expect(
      roster.rows.slice(firstSender).every((row) => row.sender !== undefined)
    ).toBe(true);
    expect(keys(roster.rows)).toEqual(
      expect.arrayContaining([
        "asha@delta.example",
        "ben@echo.example",
        "cleo@fox.example",
      ])
    );
    // The answer's list, as short as an answer's, names them after the people too.
    const listing = listedOf(roster.rows, {
      most: 10,
      split: undefined,
      quietBefore,
    });
    const listedSenders = listing.listed.filter(
      (row) => row.sender !== undefined
    );
    expect(listedSenders.map(({ key }) => key)).toEqual([
      "offers@shop.example",
      "news@letters.example",
    ]);
    expect(listing.listed.at(-1)?.sender).toBeDefined();
    // Under any other scope no row is a list or a machine, and the rows are as they were.
    const anyone = rosterOf({
      mail: [...mailbox(), ...crowd],
      own: [own],
      liveFrom,
      quietBefore,
      group: "person",
      scope: "anyone",
    });
    expect(anyone.rows.some((row) => row.sender !== undefined)).toBe(false);
  });

  it("says the same in every language its words are kept in", () => {
    for (const words of Object.values(copy.recordsReadIn)) {
      for (const key of [
        "firstTime",
        "quietOwedInTouch",
        "quietSenders",
        "scopeInTouch",
        "scopeAnyone",
        "scopeEverything",
      ] as const) {
        expect(words[key].length).toBeGreaterThan(0);
      }
    }
  });
});

describe("an answer to the question, read in code first (QCN51)", () => {
  const labels = copy.quietWhomChoices;

  it.each([
    [labels[0], "in_touch"],
    [labels[1], "anyone"],
    [labels[2], "everything"],
    ["1", "in_touch"],
    ["#2", "anyone"],
    ["3.", "everything"],
    ["option 3", "everything"],
    ["the first", "in_touch"],
    ["second one", "anyone"],
    ["the last one", "everything"],
    ["just people", "in_touch"],
    ["Everyone", "anyone"],
    ["everything", "everything"],
  ] as const)("reads %j as %s", (words, scope) => {
    expect(quietPickOf(words, labels)).toBe(scope);
  });

  it.each(["4", "people", "what's the difference?", "", "yes"])(
    "leaves %j to the decision layer",
    (words) => {
      expect(quietPickOf(words, labels)).toBeUndefined();
    }
  );

  it("offers the three choices in the order the scopes go, the first the one most meant", () => {
    expect(labels).toHaveLength(quietScopes.length);
    expect(quietScopes[0]).toBe("in_touch");
    for (const label of labels) expect(label.length).toBeLessThanOrEqual(40);
  });
});

describe("the decision layer's readings, from the registry (QCN50, QCN51)", () => {
  it("asks whether it is a count of who went quiet and whom it says, and reads unsure as unsaid", () => {
    const reading = quietAskReading(seedPrompts, {
      message: "Who have I gone quiet with in the last three months?",
    });
    expect(reading.request.questions.map(({ id }) => id)).toEqual([
      "asks_quiet",
      "quiet_whom",
    ]);
    expect(
      reading.read([
        { id: "asks_quiet", value: true, probability: 0.9 },
        { id: "quiet_whom", value: "not_said", probability: 0.9 },
      ])
    ).toEqual({ quiet: true, said: undefined });
    expect(
      reading.read([
        { id: "asks_quiet", value: true, probability: 0.9 },
        { id: "quiet_whom", value: "everything", probability: 0.55 },
      ])
    ).toEqual({ quiet: true, said: undefined });
    expect(
      reading.read([
        { id: "asks_quiet", value: true, probability: 0.9 },
        { id: "quiet_whom", value: "in_touch", probability: 0.93 },
      ])
    ).toEqual({ quiet: true, said: "in_touch" });
    // A value with no chance is unsettled, never a yes (QQ1).
    expect(reading.read([{ id: "asks_quiet", value: true }])).toEqual({
      quiet: false,
      said: undefined,
    });
  });

  it("reads a typed answer against the three choices, and none below its line", () => {
    const reading = quietAnswerReading(seedPrompts, {
      question: copy.quietWhom,
      choices: copy.quietWhomChoices,
      reply: "only the ones I actually talk to",
    });
    expect(reading.request.questions.map(({ id }) => id)).toEqual([
      "quiet_choice",
    ]);
    expect(
      reading.read([
        { id: "quiet_choice", value: "in_touch", probability: 0.8 },
      ])
    ).toBe("in_touch");
    expect(
      reading.read([{ id: "quiet_choice", value: "none", probability: 0.9 }])
    ).toBeUndefined();
    expect(
      reading.read([{ id: "quiet_choice", value: "anyone", probability: 0.4 }])
    ).toBeUndefined();
  });
});

describe("the question in the language their ask was in (QCN61)", () => {
  it("goes in Hinglish or Hindi where the copy has it, else English", () => {
    expect(quietWordsIn(copy, "hinglish")).toMatchObject({
      question: copy.quietWhomIn.hinglish?.question,
      language: "hinglish",
    });
    expect(quietWordsIn(copy, "Devanagari").language).toBe("Devanagari");
    expect(quietWordsIn(copy, "Tamil")).toMatchObject({
      question: copy.quietWhom,
      language: undefined,
    });
    expect(quietWordsIn(copy, undefined).choices).toEqual(
      copy.quietWhomChoices
    );
  });

  it("has three short choices in each language, in the scopes' order, each one a different choice", () => {
    for (const written of Object.values(copy.quietWhomIn)) {
      expect(written.choices).toHaveLength(quietScopes.length);
      for (const [at, label] of written.choices.entries()) {
        expect(label.length).toBeLessThanOrEqual(32);
        expect(quietPickIn(label, copy)).toBe(quietScopes[at]);
      }
    }
  });

  it.each([
    ["sirf", "in_touch"],
    ["sab kuch", "everything"],
    ["सिर्फ़", "in_touch"],
    ["सब कुछ", "everything"],
    ["2", "anyone"],
  ] as const)("reads %j as %s in any language's choices", (words, scope) => {
    expect(quietPickIn(words, copy)).toBe(scope);
  });

  it("keeps a Devanagari word whole: a vowel sign is no break in it", () => {
    const [first = ""] = copy.quietWhomIn.Devanagari?.choices ?? [];
    // "सि" alone is no word of the choice's; read as a break, the sign made it one.
    expect(quietPickOf("स", [first])).toBeUndefined();
  });
});
