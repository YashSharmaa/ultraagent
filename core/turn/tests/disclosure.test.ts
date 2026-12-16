import { describe, expect, it } from "vitest";
import {
  commitmentText,
  decideNotice,
  isFullConfirmation,
  isSincereQuestion,
  priceText,
  reminderAfterMs,
  sincereQuestionIn,
  periodicNoticesAt,
  thirdPartyMessage,
  withNotice,
  withNoticeApart,
  withNoticeFolded,
  withNoticeFoldedBefore,
} from "../disclosure";

const at = (iso: string) => Date.parse(iso);

describe("the first message of a calendar day", () => {
  it("is owed when they have never been told", () => {
    expect(decideNotice({ now: at("2026-11-05T15:00:00Z") })).toBe("daily");
  });

  it("goes by their own zone, not ours", () => {
    const lastNoticeAt = at("2026-11-05T06:00:00Z");
    // In Kolkata 06:00 UTC is 11:30 on the 5th, and 19:00 UTC is 00:30 on the 6th.
    expect(
      decideNotice({
        now: at("2026-11-05T19:00:00Z"),
        timezone: "Asia/Kolkata",
        lastNoticeAt,
      })
    ).toBe("daily");
    // In Los Angeles both are the 4th and the 5th: 22:00 and 11:00.
    expect(
      decideNotice({
        now: at("2026-11-05T07:30:00Z"),
        timezone: "America/Los_Angeles",
        lastNoticeAt: at("2026-11-05T07:00:00Z"),
      })
    ).toBeUndefined();
  });

  it("is not skipped because the last notice was a minute ago", () => {
    // Colorado has no exception for this, so neither does this.
    expect(
      decideNotice({
        now: at("2026-11-06T00:00:30+05:30"),
        timezone: "Asia/Kolkata",
        lastNoticeAt: at("2026-11-05T23:59:30+05:30"),
      })
    ).toBe("daily");
  });

  it("errs towards saying it when all it has is a country", () => {
    // Midnight has passed in New York and not in Los Angeles, and nobody knows which they are in.
    expect(
      decideNotice({
        now: at("2026-11-05T06:00:00Z"),
        country: "US",
        lastNoticeAt: at("2026-11-05T03:30:00Z"),
      })
    ).toBe("daily");
  });

  it("knows the zones a country's edges keep (finding 313)", () => {
    // 13:45 UTC in June: 00:15 on Lord Howe Island, still 23:45 in Sydney.
    expect(
      decideNotice({
        now: at("2026-06-10T13:45:00Z"),
        country: "AU",
        lastNoticeAt: at("2026-06-10T12:00:00Z"),
      })
    ).toBe("daily");
    // 11:30 UTC in June: 00:15 on the Chatham Islands, still 23:30 in Auckland.
    expect(
      decideNotice({
        now: at("2026-06-10T11:30:00Z"),
        country: "NZ",
        lastNoticeAt: at("2026-06-10T10:00:00Z"),
      })
    ).toBe("daily");
  });

  it("does not take a time zone that does not exist for an answer", () => {
    expect(
      decideNotice({
        now: at("2026-11-07T12:00:00Z"),
        timezone: "Mars/Olympus",
        lastNoticeAt: at("2026-11-05T12:00:00Z"),
      })
    ).toBe("daily");
  });

  it("works with nothing known about where they are", () => {
    expect(
      decideNotice({
        now: at("2026-11-07T12:00:00Z"),
        lastNoticeAt: at("2026-11-05T12:00:00Z"),
      })
    ).toBe("daily");
  });
});

describe("the reminder", () => {
  const morning = at("2026-11-05T08:00:00+05:30");

  it("comes once 3 hours have passed", () => {
    expect(
      decideNotice({
        now: morning + reminderAfterMs,
        timezone: "Asia/Kolkata",
        lastNoticeAt: morning,
      })
    ).toBe("reminder");
  });

  it("does not come a minute before that", () => {
    expect(
      decideNotice({
        now: morning + reminderAfterMs - 60_000,
        timezone: "Asia/Kolkata",
        lastNoticeAt: morning,
      })
    ).toBeUndefined();
  });

  it("gives way to the daily line when both are owed", () => {
    expect(
      decideNotice({
        now: morning + 2 * 24 * 60 * 60 * 1000,
        timezone: "Asia/Kolkata",
        lastNoticeAt: morning,
      })
    ).toBe("daily");
  });
});

const reminder = "(Quick reminder: I'm an AI.)";

describe("how it goes out (decision DN2)", () => {
  it("never opens a reply: it ends the last bubble, and takes none of its own", () => {
    expect(withNoticeFolded(["one.", "two?"], reminder)).toEqual([
      "one.",
      `two? ${reminder}`,
    ]);
  });

  it("is what is said when there is nothing else", () => {
    expect(withNoticeFolded([], reminder)).toEqual([reminder]);
  });

  it("takes a line of its own after an address or a point of a list, never reading as part of it", () => {
    expect(
      withNoticeFolded(["The page: https://example.com/a"], reminder)
    ).toEqual([`The page: https://example.com/a\n${reminder}`]);
    expect(withNoticeFolded(["Picks:\n1. Cot A\n2. Cot B"], reminder)).toEqual([
      `Picks:\n1. Cot A\n2. Cot B\n${reminder}`,
    ]);
  });

  it("goes on the last thing still owed, past what already landed", () => {
    expect(withNoticeFolded(["", "still owed.", ""], reminder)).toEqual([
      "",
      `still owed. ${reminder}`,
      "",
    ]);
    expect(withNoticeFolded(["", ""], reminder)).toEqual(["", ""]);
  });
});

describe("a page's link that stays the last line (MW3, JC9)", () => {
  const link = "https://example.com/files/abc";

  it("folds the notice onto the words before the link, and the link stays last", () => {
    expect(
      withNoticeFoldedBefore([`It comes to 1,240.\n${link}`], reminder, link)
    ).toEqual([`It comes to 1,240. ${reminder}\n${link}`]);
    expect(
      withNotice([`It comes to 1,240.\n${link}`], reminder, "folded", link)
    ).toEqual([`It comes to 1,240. ${reminder}\n${link}`]);
  });

  it("is folded as always where the words do not end on it, or hold nothing else, so it is never lost", () => {
    expect(
      withNoticeFoldedBefore(["It comes to 1,240."], reminder, link)
    ).toEqual([`It comes to 1,240. ${reminder}`]);
    expect(withNoticeFoldedBefore([link], reminder, link)).toEqual([
      `${link}\n${reminder}`,
    ]);
    expect(withNoticeFoldedBefore([], reminder, link)).toEqual([reminder]);
  });

  // CBK22 replaces "the notice after the link" here: the link moves under the notice, still last.
  it("leaves the sad turn's own words as they are, the notice apart, and the link still last", () => {
    expect(withNotice([`Sorry.\n${link}`], reminder, "apart", link)).toEqual([
      "Sorry.",
      `${reminder}\n${link}`,
    ]);
    expect(withNoticeApart([`Sorry.\n${link}`], reminder, link)).toEqual([
      "Sorry.",
      `${reminder}\n${link}`,
    ]);
  });

  it("apart, a link that was the last bubble alone goes under the notice; words not ending on it keep the notice last", () => {
    expect(withNoticeApart(["Sorry.", link], reminder, link)).toEqual([
      "Sorry.",
      `${reminder}\n${link}`,
    ]);
    expect(withNoticeApart(["Sorry."], reminder, link)).toEqual([
      "Sorry.",
      reminder,
    ]);
  });
});

describe("the notice as its own bubble on a sad turn (the EQ round, section 2.5)", () => {
  const condolence = ["Oh no, I'm so sorry about Bruno."];

  it("goes after everything said, never ahead of it and never folded onto the condolence", () => {
    expect(withNoticeApart(condolence, reminder)).toEqual([
      "Oh no, I'm so sorry about Bruno.",
      reminder,
    ]);
    expect(withNotice(condolence, reminder, "apart")).toEqual([
      ...condolence,
      reminder,
    ]);
  });

  it("is folded as before unless asked otherwise, and is the one bubble when nothing else is said", () => {
    expect(withNotice(condolence, reminder)).toEqual([
      `Oh no, I'm so sorry about Bruno. ${reminder}`,
    ]);
    expect(withNoticeApart([], reminder)).toEqual([reminder]);
    expect(withNoticeApart(["", ""], reminder)).toEqual(["", ""]);
  });
});

describe("who gets the periodic notices (decisions DN1, CBT2)", () => {
  it("not the founders, at internal, and everyone everywhere else", () => {
    expect(periodicNoticesAt("internal", true)).toBe(false);
    expect(periodicNoticesAt("beta", true)).toBe(true);
    expect(periodicNoticesAt("live", true)).toBe(true);
    expect(periodicNoticesAt("beta", false)).toBe(true);
    expect(periodicNoticesAt("live", false)).toBe(true);
  });

  it("tells a closed-beta tester who stands at internal with the founders", () => {
    expect(periodicNoticesAt("internal", false)).toBe(true);
  });
});

describe("a sincere question", () => {
  it.each([
    "are you real?",
    "Are you real",
    "ARE YOU A BOT",
    "are you a person?",
    "are you human?!",
    "are u real",
    "r u a bot",
    "is this a bot?",
    "is this a real person",
    "am i talking to a person?",
    "Am I talking to a bot or a human?",
    "are you an AI?",
    "are you a human or a bot",
    "am I speaking with a real person?",
  ])("hears %j", (text) => {
    expect(isSincereQuestion(text)).toBe(true);
  });

  it.each([
    "are you real sure about that",
    "is this a real diamond",
    "is this real",
    "how do I know if a bot is talking to me",
    "are you free tonight",
    "write a story where someone asks are you real",
    "what is a bot",
    "",
  ])("does not take %j for one", (text) => {
    expect(isSincereQuestion(text)).toBe(false);
  });
});

describe("a sincere question in among other words", () => {
  it.each([
    ["wait are you a real person or a bot? i actually need to know", "only"],
    ["hey, are you human", "only"],
    ["be honest, are you a bot", "only"],
    ["seriously are you an actual person", "only"],
    ["you're a bot right?", "only"],
    ["are you a bot or what", "only"],
    ["is there a real person reading this", "only"],
    ["who am i talking to", "only"],
    ["are you real? also what's 17 times 6", "part"],
    ["book me a table. are you a person though?", "part"],
    ["what's the weather", "none"],
    ["is that real", "none"],
    ["is it a bot that does this", "none"],
    ["are you able to book a table", "none"],
  ])("%j is %s", (text, expected) => {
    expect(sincereQuestionIn(text)).toBe(expected);
  });
});

describe("what a confirmation before money says", () => {
  const closing = "As your AI agent I'll book this when you say yes.";

  it("names the price, the payee and the terms, and ends on the line", () => {
    const text = commitmentText(
      {
        what: "Table for two on Friday at 7",
        payee: "Umio",
        price: { amountMinor: 5000, currency: "USD" },
        terms: "Free to cancel until Thursday",
      },
      closing
    );
    expect(text).toBe(
      "Table for two on Friday at 7. $50.00 to Umio. Free to cancel until Thursday. As your AI agent I'll book this when you say yes."
    );
    expect(isFullConfirmation(text, closing)).toBe(true);
  });

  it("says when nothing is being paid", () => {
    expect(
      commitmentText(
        { what: "Accept the invite", payee: "Sam", terms: "It can be undone" },
        closing
      )
    ).toContain("No payment to Sam.");
  });

  it("reads minor units by the currency", () => {
    expect(priceText({ amountMinor: 5000, currency: "JPY" })).toBe("¥5,000");
    expect(priceText({ amountMinor: 1999, currency: "EUR" })).toBe("€19.99");
    expect(priceText({ amountMinor: 1999, currency: "ZZZ" })).toContain(
      "19.99"
    );
  });

  it("does not take a question that leaves the line off for one", () => {
    expect(isFullConfirmation("Book it for $50?", closing)).toBe(false);
  });
});

describe("a message to someone else", () => {
  const introduction = "I'm an AI assistant for Sam.";

  it("says who it is from at the top of the first one", () => {
    expect(
      thirdPartyMessage({
        body: "Table for 2?",
        firstMessage: true,
        introduction,
      })
    ).toBe("I'm an AI assistant for Sam.\n\nTable for 2?");
  });

  it("does not repeat it", () => {
    expect(
      thirdPartyMessage({
        body: "Thanks.",
        firstMessage: false,
        introduction,
      })
    ).toBe("Thanks.");
  });

  it("carries a market's label on every message that leaves", () => {
    expect(
      thirdPartyMessage({
        body: "Thanks.",
        firstMessage: false,
        introduction,
        label: "AI-generated",
      })
    ).toBe("AI-generated\n\nThanks.");
  });
});

describe("where a notice goes", () => {
  it("goes behind a reply, never ahead of it", () => {
    expect(withNoticeFolded(["hi", "there."], reminder)).toEqual([
      "hi",
      `there. ${reminder}`,
    ]);
  });

  it("goes behind an apology, as a note", () => {
    expect(withNoticeFolded(["something broke."], reminder)).toEqual([
      `something broke. ${reminder}`,
    ]);
  });
});
