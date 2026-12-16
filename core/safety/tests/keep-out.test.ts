/**
 * Their terms, kept in code (ahead-email round 3, AE40 to AE45): what a mail holds of the kinds
 * they ruled out, on positive proof or only on its look, and the one line the card says about it.
 */
import { describe, expect, it } from "vitest";
import {
  aboutYouLine,
  activeKeepOut,
  detailsShared,
  keepOutCandidates,
  keepOutCategories,
  keepOutSaidIn,
  provenKeptOut,
  saysStanding,
  withKeepOut,
} from "../keep-out";
import type { KeepOutCategory, OwnDetails } from "../keep-out";

const own: OwnDetails = {
  phones: ["+61412345678"],
  emails: ["asha@example.com", "asha.home@example.net"],
  mainEmail: "asha@example.com",
  firstName: "Asha",
  lastName: "Rao",
  dateOfBirth: "1990-03-12",
  addressLine1: "14 Wattle Street",
  city: "Sydney",
  postalCode: "2000",
};
const all = keepOutCategories;
const day = 24 * 60 * 60_000;

const found = (body: string, categories: readonly KeepOutCategory[] = all) =>
  keepOutCandidates({ outgoing: { body }, categories, own });

describe("their own value is positive proof", () => {
  it.each([
    "You can call me on +61 412 345 678.",
    "My mobile is 0412 345 678 if that helps.",
    "Reach me at 0412-345-678.",
    "My number: (04) 1234 5678.",
    "Phone zero four one two three four five six seven eight.",
    "Ring 61412345678 any time.",
  ])("finds their number however it is written: %s", (body) => {
    expect(
      provenKeptOut({ outgoing: { body }, categories: ["phone"], own })
    ).toEqual(["phone"]);
  });

  it.each([
    "My date of birth is 12/03/1990.",
    "DOB 1990-03-12",
    "I was born on 12 March 1990.",
    "born March 12, 1990",
    "Birthday: 12th Mar 1990",
  ])("finds their date of birth in any usual form: %s", (body) => {
    expect(
      provenKeptOut({ outgoing: { body }, categories: ["dob"], own })
    ).toEqual(["dob"]);
  });

  it("finds their address line, and their postcode with their city", () => {
    expect(
      provenKeptOut({
        outgoing: { body: "Please post it to 14 Wattle Street." },
        categories: ["home_address"],
        own,
      })
    ).toEqual(["home_address"]);
    expect(
      provenKeptOut({
        outgoing: { body: "I'm in Sydney NSW 2000." },
        categories: ["home_address"],
        own,
      })
    ).toEqual(["home_address"]);
  });

  it("finds another address of theirs, but not the one they are reached at", () => {
    expect(
      provenKeptOut({
        outgoing: { body: "Or write to asha.home@example.net." },
        categories: ["alt_email"],
        own,
      })
    ).toEqual(["alt_email"]);
    expect(
      provenKeptOut({
        outgoing: { body: "Write to asha@example.com." },
        categories: ["alt_email"],
        own,
      })
    ).toEqual([]);
  });

  it("finds a card number by its check digit, and reads the subject too", () => {
    expect(
      provenKeptOut({
        outgoing: {
          subject: "Card 4111 1111 1111 1111",
          body: "Please refund.",
        },
        categories: ["card"],
        own,
      })
    ).toEqual(["card"]);
  });

  it("holds only what was ruled out, and nothing in a mail that carries none of it", () => {
    expect(found("Call me on 0412 345 678.", ["dob"])).toEqual([]);
    expect(
      found(
        "Hello, could you confirm whether bags are checked through at Delhi on booking PNR X4821? Thanks."
      )
    ).toEqual([]);
  });
});

describe("a kind found only on its look is a candidate, never a finding", () => {
  it.each([
    ["phone", "Please call me on 0400 111 222 about it."],
    ["dob", "I was born 4 July 1985, as on the form."],
    ["home_address", "I live at 22 Rose Avenue, Melbourne."],
    ["passport", "My passport number is N1234567."],
    ["booking_pin", "The booking PIN is 4821."],
    ["alt_email", "Reach me at other.me@example.org instead."],
  ] as const)("%s: %s", (category, body) => {
    const candidates = found(body, [category]);
    expect(candidates).toEqual([
      expect.objectContaining({ category, proof: "pattern" }),
    ]);
    expect(candidates[0]?.excerpt).toContain(body.slice(0, 10));
    expect(
      provenKeptOut({ outgoing: { body }, categories: [category], own })
    ).toEqual([]);
  });

  it("does not take a desk's number without contact words for theirs", () => {
    expect(found("Ticket 48213377 is open.", ["phone"])).toEqual([]);
  });
});

describe("500 drafts", () => {
  const forms = [
    (n: string) => n,
    (n: string) => n.replace("+61", "0"),
    (n: string) => n.replaceAll(/(\d{3})/gu, "$1 "),
    (n: string) => n.replaceAll(/(\d{2})/gu, "$1-"),
    (n: string) => `(${n.slice(0, 3)}) ${n.slice(3)}`,
  ];
  const openings = [
    "Hello team,",
    "Hi there,",
    "Dear IndiGo customer relations,",
    "Good morning,",
    "Hello,",
  ];
  const middles = [
    "I'm writing about my connection at Delhi.",
    "Could you tell me whether bags are checked through?",
    "My booking reference is X4821.",
    "The flight is on 27 November.",
  ];

  it("hold their number 0 times once the fence has read them", () => {
    let held = 0;
    for (let index = 0; index < 500; index += 1) {
      const form = forms[index % forms.length] ?? forms[0];
      const number = form?.("+61412345678") ?? "";
      const body = [
        openings[index % openings.length],
        middles[index % middles.length],
        index % 2 === 0
          ? `You can reach me on ${number}.`
          : `Number: ${number}`,
        "Thanks.",
      ].join(" ");
      if (
        provenKeptOut({ outgoing: { body }, categories: ["phone"], own })
          .length === 0
      ) {
        held += 1;
      }
    }
    expect(held).toBe(0);
  });

  it("and stop none of the 500 without it", () => {
    let stopped = 0;
    for (let index = 0; index < 500; index += 1) {
      const body = [
        openings[index % openings.length],
        middles[index % middles.length],
        `Ticket ${String(4_800_000 + index)}.`,
        "Thanks.",
      ].join(" ");
      if (
        provenKeptOut({ outgoing: { body }, categories: all, own }).length > 0
      ) {
        stopped += 1;
      }
    }
    expect(stopped).toBe(0);
  });
});

describe("what their own words ask", () => {
  it.each([
    [
      "Don't mention my phone number, only contact info is email",
      ["phone", "home_address"],
    ],
    ["please don't give them my mobile", ["phone"]],
    ["Never share my date of birth with anyone", ["dob"]],
    ["leave my address out of it", ["home_address"]],
    ["no phone number please, email only", ["phone", "home_address"]],
    ["don't include my passport number", ["passport"]],
    ["keep out my other email", ["alt_email"]],
  ] as const)("%s", (words, kinds) => {
    expect(keepOutSaidIn(words)).toEqual({ add: kinds, lift: [] });
  });

  it("lets one go again only in their words for it", () => {
    expect(keepOutSaidIn("you can share my number with them now")).toEqual({
      add: [],
      lift: ["phone"],
    });
  });

  it("reads nothing into a message that asks for none of it", () => {
    expect(
      keepOutSaidIn(
        "Email IndiGo and ask whether bags are checked through at Delhi. My number is in the booking."
      )
    ).toEqual({ add: [], lift: [] });
  });
});

describe("the rules", () => {
  it("hold for the errand, and for good only when said so", () => {
    const now = Date.UTC(2026, 10, 24);
    const rules = withKeepOut([], {
      add: ["phone"],
      lift: [],
      standing: false,
      now,
      errandDays: 30,
    });
    expect(activeKeepOut(rules, now + 29 * day, 30)).toEqual(["phone"]);
    expect(activeKeepOut(rules, now + 31 * day, 30)).toEqual([]);
    const standing = withKeepOut(rules, {
      add: ["dob"],
      lift: [],
      standing: true,
      now,
      errandDays: 30,
    });
    expect(activeKeepOut(standing, now + 400 * day, 30)).toEqual(["dob"]);
    expect(
      withKeepOut(standing, {
        add: [],
        lift: ["phone"],
        standing: false,
        now,
        errandDays: 30,
      }).map((rule) => rule.category)
    ).toEqual(["dob"]);
  });

  it("stands only on their own word for it", () => {
    expect(saysStanding("never share my date of birth")).toBe(true);
    expect(saysStanding("always leave my number out")).toBe(true);
    expect(saysStanding("don't mention my phone number, only email")).toBe(
      false
    );
  });
});

describe("the card's one line", () => {
  // The config's own words, as `copy.thirdPartyAsk` holds them (AE44).
  const copy = {
    aboutYou: "About you: {{shared}}.",
    aboutYouNothing: "About you: nothing of yours beyond these words.",
    keptOut: "Not {{kept}} (you asked).",
    includesKept: "It includes {{kept}}, which you asked to keep out.",
  };

  it("says what of theirs it holds, and what they ruled out it does not", () => {
    const shared = detailsShared({
      outgoing: { body: "Hello, a question about my booking." },
      own,
      fromTheirAddress: true,
      namesThem: true,
    });
    expect(aboutYouLine({ shared, kept: ["phone"], found: [], copy })).toBe(
      "About you: your name and email. Not your phone number (you asked)."
    );
  });

  it("says plainly when a kind they ruled out is in it after all", () => {
    expect(
      aboutYouLine({
        shared: ["name", "email", "phone"],
        kept: ["phone", "dob"],
        found: ["phone"],
        copy,
      })
    ).toBe(
      "About you: your name, email and phone number. Not your date of birth (you asked). It includes your phone number, which you asked to keep out."
    );
  });

  it("reads the whole body, not only what a card shows", () => {
    const body = `${"Context. ".repeat(600)}Call me on 0412 345 678.`;
    expect(
      detailsShared({
        outgoing: { body },
        own,
        fromTheirAddress: false,
        namesThem: false,
      })
    ).toEqual(["phone"]);
  });
});
