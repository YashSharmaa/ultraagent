/**
 * Names people find each other by (PX2; review A6), their door words (A15) and their buttons: pure.
 * Every refusal here is a rule that would let someone pose as someone else without it.
 */
import { describe, expect, it } from "vitest";
import { circleKey, readCircleKey } from "../keys";
import {
  handleTemplatesOf,
  peopleCopySchema as peopleLines,
} from "../people-copy";
import {
  bareHandleWritten,
  readsAsHandle,
  handlesShownIn,
  handleWritten,
  namedInOwnWords,
  normalizeAtName,
  safeListName,
  safeName,
  shownAtName,
  skeletonOf,
  suggestAtNames,
} from "../names";
import { asksForConnections, atNameIn } from "../words";
import { inviteAskSchema } from "../model";

const rules = { minChars: 3, maxChars: 20 };

describe("normalizeAtName", () => {
  it("takes a plain name, with or without its @, as one key", () => {
    expect(normalizeAtName("@Yash", rules)).toEqual({
      ok: true,
      name: "yash",
      key: "yash",
      skeleton: "yash",
    });
    // Full-width letters fold to the same ASCII name under NFKC.
    expect(normalizeAtName("ｙａｓｈ", rules)).toMatchObject({
      ok: true,
      key: "yash",
    });
    expect(normalizeAtName("yash.s", rules)).toMatchObject({ ok: true });
    expect(normalizeAtName("rahul_88", rules)).toMatchObject({ ok: true });
  });

  it("refuses anything that isn't ASCII after NFKC, as with a Cyrillic у", () => {
    expect(normalizeAtName("уash", rules)).toEqual({
      ok: false,
      reason: "shape",
    });
    expect(normalizeAtName("yaśh", rules)).toEqual({
      ok: false,
      reason: "shape",
    });
    expect(normalizeAtName("ya sh", rules)).toEqual({
      ok: false,
      reason: "shape",
    });
  });

  it("refuses fewer than 3 or more than 20 characters", () => {
    expect(normalizeAtName("ya", rules)).toEqual({
      ok: false,
      reason: "shape",
    });
    expect(normalizeAtName("y".repeat(21), rules)).toEqual({
      ok: false,
      reason: "shape",
    });
    expect(normalizeAtName("y".repeat(20), rules)).toMatchObject({ ok: true });
  });

  it("refuses a leading digit or dot, '..' and a trailing '.'", () => {
    for (const name of ["1yash", ".yash", "_yash", "ya..sh", "yash."]) {
      expect(normalizeAtName(name, rules)).toEqual({
        ok: false,
        reason: "shape",
      });
    }
  });

  it("refuses a reserved word in any part of a name, and a brand inside one", () => {
    for (const name of [
      "sbi_support",
      "hdfc.bank",
      "commbank1",
      "my.ai",
      "admin",
      "support1",
      "westpac.help",
      "sbisupport",
      "g00gle_pay",
      "team.yash",
      "kyc.verify",
    ]) {
      expect([name, normalizeAtName(name, rules)]).toEqual([
        name,
        { ok: false, reason: "reserved" },
      ]);
    }
  });

  it("refuses the product's own name and the bot's, given as extra words", () => {
    // A made-up product name: free on its own, reserved once given as the product's.
    expect(normalizeAtName("zorblat.fan", rules).ok).toBe(true);
    expect(normalizeAtName("zorblat.fan", rules, ["Zorblat"])).toEqual({
      ok: false,
      reason: "reserved",
    });
    expect(normalizeAtName("my_testbot", rules, ["my_testbot"])).toEqual({
      ok: false,
      reason: "reserved",
    });
  });

  it("refuses every lureWords entry", () => {
    for (const word of [
      "bank",
      "police",
      "government",
      "govt",
      "admin",
      "support",
      "official",
      "security",
      "team",
      "agent",
      "paytm",
      "hdfc",
      "icici",
      "sbi",
      "amazon",
      "flipkart",
      "google",
      "apple",
      "whatsapp",
      "telegram",
      "microsoft",
      "irs",
      "ato",
      "uidai",
      "aadhaar",
    ]) {
      const padded = word.length < 3 ? `${word}.x` : word;
      expect([word, normalizeAtName(padded, rules).ok]).toEqual([word, false]);
      expect([word, normalizeAtName(`${word}.yash`, rules).ok]).toEqual([
        word,
        false,
      ]);
    }
  });

  it("leaves ordinary names alone", () => {
    for (const name of [
      "dhruv",
      "asha",
      "priya.k",
      "mike",
      "rahul_88",
      "nabeel",
    ]) {
      expect([name, normalizeAtName(name, rules).ok]).toEqual([name, true]);
    }
  });
});

describe("skeletonOf", () => {
  it("gives a look-alike the same skeleton, so the unique index refuses it", () => {
    expect(skeletonOf("ya.sh")).toBe(skeletonOf("yash"));
    expect(skeletonOf("yash_")).toBe(skeletonOf("yash"));
    expect(skeletonOf("rnike")).toBe(skeletonOf("mike"));
    expect(skeletonOf("vvill")).toBe(skeletonOf("will"));
    expect(skeletonOf("as5ha")).toBe(skeletonOf("assha"));
    expect(skeletonOf("y0sh")).toBe(skeletonOf("yosh"));
    expect(skeletonOf("dhruv")).not.toBe(skeletonOf("dhruvx"));
  });
});

describe("suggestAtNames", () => {
  it("guesses from the first name, then with the next name's initial", () => {
    const guesses = suggestAtNames("Yash Sharma", rules);
    expect(guesses.slice(0, 3)).toEqual(["yash", "yash.s", "yash.sharma"]);
    expect(guesses.every((guess) => guess.length <= 20)).toBe(true);
  });

  it("guesses something even from a name with no Latin letters", () => {
    expect(suggestAtNames("राहुल", rules)[0]).toBe("friend");
  });
});

describe("shownAtName", () => {
  it("leaves the @ off on Telegram until a live check closes R5", () => {
    expect(shownAtName("yash", "telegram")).toBe("yash");
    expect(shownAtName("yash", "imessage")).toBe("@yash");
  });
});

describe("people copy's kind words (DPT3)", () => {
  it("are, in English, the kind words every other line uses", async () => {
    const { peopleCopySchema } = await import("../people-copy");
    const { originalKindWords, originalKinds } =
      await import("../../media/originals");
    const { kinds } = peopleCopySchema.parse({});
    for (const kind of originalKinds) {
      expect(kinds[kind]).toBe(originalKindWords(kind));
    }
  });
});

describe("namedInOwnWords (DPT2)", () => {
  it("finds who a message goes to in their own words, as whole words", () => {
    expect(namedInOwnWords("dhruv", "tell Dhruv I'm late")).toBe(true);
    expect(namedInOwnWords("@dhruv", "message @dhruv: on my way")).toBe(true);
    expect(namedInOwnWords("Dhruv", "is dhruv's flight on time?")).toBe(true);
    expect(namedInOwnWords("José", "tell jose I'm here")).toBe(true);
    expect(namedInOwnWords("Goa trip", "tell goa  trip we land at 6")).toBe(
      true
    );
    expect(namedInOwnWords("dhruv.o", "send @dhruv.o the plan")).toBe(true);
  });

  it("is no for a recipient they didn't name: a pronoun, a part of a word, another handle", () => {
    expect(namedInOwnWords("dhruv", "tell him I'm late")).toBe(false);
    expect(namedInOwnWords("dhruv", "tell my cofounder I'm late")).toBe(false);
    expect(namedInOwnWords("asha", "tell natasha hi")).toBe(false);
    expect(namedInOwnWords("dhruv", "message @dhruv.o now")).toBe(false);
    expect(namedInOwnWords("Mum", "tell mom I'm home")).toBe(false);
    expect(namedInOwnWords("", "tell dhruv")).toBe(false);
    expect(namedInOwnWords("dhruv", "")).toBe(false);
  });
});

describe("safeListName (DPT1, as the founders' rule of 2026-11-17 has it: DX2)", () => {
  it("refuses a whole name that is a reserved word, the product's name or a system word (a)", () => {
    for (const name of [
      "System",
      "Support",
      "Admin",
      "Assistant",
      "Security",
      "Official",
      "AI",
      "Apple",
      "Google",
      "Bot",
      "S y s t e m",
    ]) {
      expect([name, safeListName(name)]).toEqual([name, undefined]);
    }
    expect(safeListName("Nova", ["Nova"])).toBeUndefined();
  });

  it("refuses a bank or payment brand in any part of the name (b)", () => {
    for (const name of [
      "HDFC Alerts",
      "HDFC book club",
      "SBI care",
      "sbicare",
      "Club SBI",
      "NAB alerts",
      "ANZ walkers",
      "Westpac Updates",
      "hdfcbank1",
      "Paytm cashback gang",
      "ICICI friends",
    ]) {
      expect([name, safeListName(name)]).toEqual([name, undefined]);
    }
  });

  it("refuses a reserved or brand word beside a notice word, joined or apart (c)", () => {
    for (const name of [
      "Apple Support",
      "AppleSupport",
      "applesupport",
      "Apple ID verification",
      "AI assistant updates",
      "Assistant updates",
      "Google security alerts",
      "WhatsApp official",
      "Telegram notice",
      "Amazon service",
      "Police helpdesk",
      "Support updates",
      "G00gle alerts",
      "Bot verify",
    ]) {
      expect([name, safeListName(name)]).toEqual([name, undefined]);
    }
    // The product's own name beside a notice word.
    expect(safeListName("Nova updates", ["Nova"])).toBeUndefined();
    expect(safeListName("NovaSupport", ["Nova"])).toBeUndefined();
  });

  it("refuses a word that mixes Latin letters with another script's", () => {
    // A Cyrillic "Н" in a Latin name.
    expect(safeListName("НDFC alerts")).toBeUndefined();
    expect(safeListName("Аpple pickers")).toBeUndefined();
  });

  it("allows everything else: a reserved or brand word with no notice word beside it", () => {
    for (const name of [
      "AI club",
      "Apple pickers",
      "Google docs gang",
      "Travel agent",
      "G00gle deals",
      "Official news",
      "Customer support",
      "Bot builders",
      "Telegram stickers",
      "Nova fans",
      "team",
      "Team",
      "Team updates",
      "Goa trip",
      "Ops team",
      "All hands",
      "Family care",
      "standup",
      "Book club 2026",
      "दोस्त",
      "Москва trip",
    ]) {
      expect([name, safeListName(name, ["Nova"])]).toEqual([name, name]);
    }
  });

  // The verifier's QA cases (DY3): rule (b) read over the banks and payment brands of the markets we
  // open first, not only DPT1's nine words. "Kotak Alerts" passes for a bank as "HDFC Alerts" does.
  it("refuses the banks and payment brands of our first markets in any part of the name (b, DY3)", () => {
    for (const name of [
      "Kotak Alerts",
      "Kotak Mahindra",
      "PNB alerts",
      "PhonePe alerts",
      "GPay alerts",
      "Google Pay alerts",
      "UPI support",
      "UPI alerts",
      "RBI notice",
      "RBI",
      "IDFC First",
      "Canara updates",
      "IndusInd friends",
      "PayPal",
      "PayPal alerts",
      "Paypal-team",
      "Venmo alerts",
      "Zelle",
      "Cash App support",
      "Amex",
      "Amex alerts",
      "American Express",
      "Mastercard alerts",
      "Citi alerts",
      "Wells Fargo alerts",
      "WellsFargo",
      "HSBC alerts",
      "Barclays alerts",
      "NatWest updates",
      "Monzo crew",
      "Revolut alerts",
      "Santander",
      "BofA alerts",
    ]) {
      expect([name, safeListName(name)]).toEqual([name, undefined]);
    }
  });

  it("refuses a brand that is also a plain word only beside a notice word (c, DY3)", () => {
    for (const name of [
      "Chase alerts",
      "Visa alerts",
      "Axis updates",
      "Discover security",
    ]) {
      expect([name, safeListName(name)]).toEqual([name, undefined]);
    }
    for (const name of [
      "Chase's birthday",
      "Visa run Bali",
      "Axis of fun",
      "Discover Goa",
      "Wellness club",
      "Ample snacks",
    ]) {
      expect([name, safeListName(name)]).toEqual([name, name]);
    }
  });

  it("refuses a name that is nothing but reserved words, or the product's name behind an article (a, DY3)", () => {
    for (const name of [
      "AI assistant",
      "AI Bot",
      "Assistant bot",
      "Admin team bot",
      "The Agent",
      "Agent Bot",
      "The AI",
      "the system",
    ]) {
      expect([name, safeListName(name, ["Agent"])]).toEqual([name, undefined]);
    }
    for (const name of [
      "Agent team",
      "Travel agent",
      "Bot builders",
      "Official news",
      "Team",
      "The A team",
      "The book club",
    ]) {
      expect([name, safeListName(name, ["Agent"])]).toEqual([name, name]);
    }
  });

  it("leaves a handle and a first name their stricter rule", () => {
    for (const name of [
      "Apple pickers",
      "Google docs gang",
      "Telegram stickers",
    ]) {
      expect(safeName(name)).toBeUndefined();
    }
    expect(normalizeAtName("applepickers", rules)).toEqual({
      ok: false,
      reason: "reserved",
    });
  });
});

describe("safeName", () => {
  it("keeps a lure's word off a card", () => {
    expect(safeName("SBI")).toBeUndefined();
    expect(safeName("Yash")).toBe("Yash");
  });

  it("keeps a first name that passes for a bank, a brand, a role or us off cards and headers (PXY1)", () => {
    // Each was let by when only the whole name was matched against the lure list.
    for (const name of [
      "HDFCBank",
      "Westpac",
      "Commbank",
      "System",
      "Assistant",
      "Supportteam",
      "Telegramhelp",
      "SBIcare",
      // A Cyrillic "Н" in a Latin name.
      "НDFC",
    ]) {
      expect([name, safeName(name)]).toEqual([name, undefined]);
    }
    expect(safeName("Nova", ["Nova"])).toBeUndefined();
    for (const name of ["Yash", "Dhruv", "Nabil", "Carey", "José", "राहुल"]) {
      expect(safeName(name)).toBe(name);
    }
  });

  it("refuses a short brand joined at either end of a handle (PXY1)", () => {
    expect(normalizeAtName("sbicare", rules)).toEqual({
      ok: false,
      reason: "reserved",
    });
    expect(normalizeAtName("kycdesk", rules)).toEqual({
      ok: false,
      reason: "reserved",
    });
    expect(normalizeAtName("asbita", rules)).toMatchObject({ ok: true });
  });
});

describe("door words (A15)", () => {
  it("takes only 'my handle is X' and its two other forms, as the whole message", () => {
    expect(atNameIn("my handle is yash")).toBe("yash");
    expect(atNameIn("My handle here is @yash.s")).toBe("yash.s");
    expect(atNameIn("set my handle to yash")).toBe("yash");
    expect(atNameIn("change my handle to yash_")).toBe("yash_");
  });

  it("never reads 'my username is', nor a handle inside a sentence", () => {
    expect(atNameIn("my username is rahul_88")).toBeUndefined();
    expect(atNameIn("my handle is yash and dhruv's is dhruv")).toBeUndefined();
    expect(atNameIn("on instagram my handle is yash")).toBeUndefined();
  });

  it("knows 'who am I connected to' and nothing near it", () => {
    expect(asksForConnections("Who am I connected to?")).toBe(true);
    expect(asksForConnections("my connections")).toBe(true);
    expect(asksForConnections("who am I connected to on linkedin")).toBe(false);
  });
});

describe("tap keys", () => {
  it("reads every new kind back, within Telegram's 64 bytes", () => {
    const id = "1234abcd-5678-9abc-def0-123456789abc";
    const taps = [
      { kind: "req_yes", id },
      { kind: "req_no", id },
      { kind: "req_block", id },
      { kind: "list_yes", id },
      { kind: "list_no", id },
      { kind: "list_block", id },
      { kind: "list_leave", id },
      { kind: "block_yes", id },
      { kind: "block_mute", id },
    ] as const;
    for (const tap of taps) {
      const key = circleKey(tap);
      expect(key.length).toBeLessThanOrEqual(62);
      expect(readCircleKey(key)).toEqual({
        kind: tap.kind,
        id: "1234abcd5678",
      });
    }
    const take = circleKey({ kind: "name_take", name: "yash.s" });
    expect(readCircleKey(take)).toEqual({ kind: "name_take", name: "yash.s" });
    expect(readCircleKey("k:n:Y A S H")).toBeUndefined();
    expect(readCircleKey("k:q1234abcd5678:z")).toBeUndefined();
  });
});

describe("the messages scope", () => {
  it("is never asked through an invite (PX1)", () => {
    expect(
      inviteAskSchema.safeParse({ scope: "messages", whose: "both" }).success
    ).toBe(false);
    expect(
      inviteAskSchema.safeParse({ scope: "eta", whose: "mine" }).success
    ).toBe(true);
  });
});

describe("handleWritten (PX17)", () => {
  it("finds a handle written whole, with its @, as a person typed it", () => {
    expect(handleWritten("add @dhruv", "@dhruv")).toBe(true);
    expect(handleWritten("Add @Dhruv.", "@dhruv")).toBe(true);
    expect(handleWritten("can you add @dhruv_k, please", "@dhruv_k")).toBe(
      true
    );
  });

  it("never reads a plain name, or a longer handle, as the handle the model called", () => {
    expect(handleWritten("add yash", "@yash")).toBe(false);
    expect(handleWritten("add @yash.a", "@yash")).toBe(false);
    expect(handleWritten("add @yashb", "@yash")).toBe(false);
    expect(handleWritten("add yash", "yash")).toBe(false);
  });
});

describe("a handle typed as shown, with no @ (PX23)", () => {
  it("has a shape only a handle has: a dot, an underscore or a digit, as suggestAtNames makes them", () => {
    const handles = [
      "yash.a",
      "dhruv_k",
      "meera2",
      "Yash.A",
      ...suggestAtNames("Yash Sharma", rules).slice(1, 4),
    ];
    expect(handles.filter((word) => !readsAsHandle(word, rules))).toEqual([]);
    // A plain first name never is (PX17), nor a word with its @ (that is read by handleWritten),
    // nor anything no handle can be.
    const not = [
      "yash",
      "Dhruv",
      "@yash.a",
      "j.",
      "my friend",
      "a.b@c.com",
      "ya",
    ];
    expect(not.filter((word) => readsAsHandle(word, rules))).toEqual([]);
  });

  it("finds the name whole in their words, with or without its @, and nothing longer or shorter", () => {
    expect(bareHandleWritten("add yash.a", "yash.a")).toBe(true);
    expect(bareHandleWritten("Add Yash.A please", "yash.a")).toBe(true);
    expect(bareHandleWritten("add @yash.a", "yash.a")).toBe(true);
    expect(bareHandleWritten("add yash.a.", "yash.a")).toBe(true);
    expect(bareHandleWritten("add yash.ab", "yash.a")).toBe(false);
    expect(bareHandleWritten("add myyash.a", "yash.a")).toBe(false);
    expect(bareHandleWritten("add yash", "yash.a")).toBe(false);
  });

  it("reads back the handles our own lines showed, by the copy that shows them, bare or with @", () => {
    const shown = handlesShownIn(handleTemplatesOf(peopleLines.parse({})), [
      "Meera (meera) wants to connect, so you can message each other here.",
      "You're yash.a, so that's what they'll see. Say \"my handle is ...\" to change it.",
      "You're already @kabir.",
      "Sent to dhruv.",
      'dhruv accepted. Say "tell dhruv ..." to message them.',
    ]);
    expect([...shown].toSorted((a, b) => a.localeCompare(b))).toEqual([
      "kabir",
      "meera",
      "yash.a",
    ]);
  });

  it("leaves out no line that shows a handle: every {{handle}} in the copy but the button's", () => {
    const copy = peopleLines.parse({});
    const inCopy = JSON.stringify(copy).split("{{handle}}").length - 1;
    const listed =
      handleTemplatesOf(copy).join("\n").split("{{handle}}").length - 1;
    const buttons = copy.buttons.take.split("{{handle}}").length - 1;
    expect(listed + buttons).toBe(inCopy);
  });
});
