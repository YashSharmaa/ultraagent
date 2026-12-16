/**
 * The agent's own address is professional (the founder's decision of 2026-11-25, rows AMH1 to
 * AMH6): `<handle>.ua@<domain>`, the handle from the name they gave at sign-up, readable and never
 * random characters, a clash offered first.last then the smallest free number, and a list of
 * handles nobody can take. Pure.
 */
import { describe, expect, it } from "vitest";
import {
  handleOfLocalPart,
  handleRefusal,
  localPartOfHandle,
  nameForms,
  numberedHandle,
  requestedHandle,
  smallestFreeNumber,
  wordPairHandle,
} from "../handle";
import { localPartOn, replyTagOn } from "../address";

const product = "UltraAgent";

// Replaced (AMH11): these three held `nameHandles`, which gave first and first.last as
// `{ preferred, base }`. A handle is now only ever a form of their own name, `nameForms`: first,
// first.last, last, initial.last and firstlast, through the lists' pre-filter, and the decision
// model reads each form left before any is claimed (`handle-reading.test.ts`).
describe("the only handles a name gives (AMH1, AMH11)", () => {
  it("are first, first.last, last, initial.last and firstlast, lower case, accents transliterated", () => {
    expect(nameForms({ first: "Yash", last: "Sharma" }, product)).toEqual([
      "yash",
      "yash.sharma",
      "sharma",
      "y.sharma",
      "yashsharma",
    ]);
    expect(nameForms({ first: "José María", last: "García" }, product)).toEqual(
      ["jose", "jose.garcia", "garcia", "j.garcia", "josegarcia"]
    );
    expect(nameForms({ first: "Zoë" }, product)).toEqual(["zoe"]);
    expect(nameForms({ first: "Søren Ødegård" }, product)).toEqual([
      "soren",
      "soren.odegard",
      "odegard",
      "s.odegard",
      "sorenodegard",
    ]);
    // A whole name typed into the first-name box reads the same as two boxes.
    expect(nameForms({ first: "Yash Sharma" }, product)).toEqual(
      nameForms({ first: "Yash", last: "Sharma" }, product)
    );
  });

  it("skips a form too short, and gives nothing when no form is usable", () => {
    expect(nameForms({ first: "Al", last: "Smith" }, product)).toEqual([
      "al.smith",
      "smith",
      "a.smith",
      "alsmith",
    ]);
    expect(nameForms({ first: "Jo" }, product)).toEqual([]);
    // A script with no Latin letters gives nothing to read, so a word pair stands in.
    expect(nameForms({ first: "राहुल" }, product)).toEqual([]);
    expect(nameForms({}, product)).toEqual([]);
    // A name that is a role or the product is never a handle.
    expect(nameForms({ first: "Support" }, product)).toEqual([]);
    expect(nameForms({ first: "Ultra Agent" }, product)).toEqual([]);
  });

  // The cold check's probe (am-close, AMH7): a form the lists refuse is never on the list.
  it("leaves out each form the lists refuse, and keeps the rest in order", () => {
    expect(nameForms({ first: "Admin", last: "Smith" }, product)).toEqual([
      "smith",
      "a.smith",
    ]);
    expect(nameForms({ first: "Supp0rt" }, product)).toEqual([]);
    expect(nameForms({ first: "Chase", last: "Smith" }, product)).toEqual([
      "chase.smith",
      "smith",
      "c.smith",
      "chasesmith",
    ]);
    expect(nameForms({ first: "Yash", last: "Admin" }, product)).toEqual([
      "yash",
    ]);
  });

  // Why the lists are only a pre-filter (AMH12): each of these leaked past them, and only the
  // decision model's reading keeps it from being claimed.
  it("lets through forms the lists cannot know, for the decision model to read", () => {
    for (const [first, last, form] of [
      ["Ultra", "Help", "ultrahelp"],
      ["Ua", "Help", "uahelp"],
      ["Sbi", "Bank", "sbibank"],
      ["Chase", "Help", "chasehelp"],
      ["Usps", "Delivery", "uspsdelivery"],
      ["Delta", "Air", "deltaair"],
    ] as const) {
      expect(nameForms({ first, last }, product)).toContain(form);
    }
  });

  it("falls back to a readable word pair, never random characters", () => {
    const pair = wordPairHandle(new Uint8Array([3, 250]));
    expect(pair).toMatch(/^[a-z]{3,10}\.[a-z]{3,10}$/u);
    expect(handleRefusal(pair, product)).toBeUndefined();
    // The same bytes, the same pair: nothing in it but the two words.
    expect(wordPairHandle(new Uint8Array([3, 250]))).toBe(pair);
    expect(() => wordPairHandle(new Uint8Array(1))).toThrow(
      "Two random bytes are needed for a word pair."
    );
  });
});

describe("the rules every handle keeps (AMH1, AMH4)", () => {
  it("takes 3 to 30 letters and digits, dots only between words, starting with a letter", () => {
    expect(handleRefusal("yash", product)).toBeUndefined();
    expect(handleRefusal("yash.sharma", product)).toBeUndefined();
    expect(handleRefusal("yash2", product)).toBeUndefined();
    expect(handleRefusal("yo", product)).toBe("length");
    expect(handleRefusal("a".repeat(31), product)).toBe("length");
    expect(handleRefusal(".yash", product)).toBe("characters");
    expect(handleRefusal("yash.", product)).toBe("characters");
    expect(handleRefusal("yash..sharma", product)).toBe("characters");
    expect(handleRefusal("yash_sharma", product)).toBe("characters");
    expect(handleRefusal("2yash", product)).toBe("characters");
    expect(handleRefusal("yash+x", product)).toBe("characters");
  });

  it("refuses a role, the product, a brand or an offensive word", () => {
    for (const role of [
      "admin",
      "support",
      "help",
      "billing",
      "security",
      "postmaster",
      "abuse",
      "noreply",
      "no.reply",
      "root",
      "hostmaster",
      "webmaster",
      "status",
      "founders",
      "team",
      "info",
      "hello",
      "mail",
      "ua",
      "yash.support",
    ]) {
      expect({ role, refusal: handleRefusal(role, product) }).toEqual({
        role,
        refusal: "reserved",
      });
    }
    expect(handleRefusal("ultraagent", product)).toBe("brand");
    // `ultra.agent.help` was this line's handle, and is refused as `reserved` now that a role is
    // refused as any word (AMH7); the product's words beside a name are still a brand.
    expect(handleRefusal("ultra.agent.yash", product)).toBe("brand");
    // `paypal.refunds` was this line's handle, refused as `reserved` now (`refunds` is a role).
    expect(handleRefusal("paypal.payouts", product)).toBe("brand");
    expect(handleRefusal("paypal.refunds", product)).toBe("reserved");
    expect(handleRefusal("google", product)).toBe("brand");
    expect(handleRefusal("fuckface", product)).toBe("offensive");
    expect(handleRefusal("dick", product)).toBe("offensive");
    // A name that only contains a short word is still a name.
    expect(handleRefusal("dickson", product)).toBeUndefined();
    expect(handleRefusal("cassandra", product)).toBeUndefined();
    expect(handleRefusal("yoshita", product)).toBeUndefined();
    expect(handleRefusal("yoshita.shit", product)).toBe("offensive");
  });

  // The cold check's probes (am-close, AMH7): a role, the product or a brand dressed up with digits
  // for letters, a number on the end, or a word beside their name, is the same handle.
  it("refuses a role word as any word, read with digits as the letters they look like", () => {
    for (const handle of [
      "yash.admin",
      "adm1n",
      "supp0rt",
      "he1p",
      "b1lling",
      "s3curity",
      "t3am",
      "admin2",
      "support.24",
      "info1",
      "yash.hello",
      "customer.service",
      "customerservice",
      "supportteam",
      "billing.team",
      "n0reply",
      "no.reply",
      "refunds",
      "receipts.desk",
      "payments",
      "invoices",
      "accounts",
      "ceo",
      "hq",
      "the.founder",
      "verify.account",
      "verification",
      "help.center",
      "help.centre",
      "helpdesk",
      "waitlist",
      "welcome",
      "trust.safety",
      "press",
      "legal",
      "privacy",
      "sales",
      "contact",
      "hello2",
      "staff",
      "official",
      "yashsupport",
      "yash.supp0rt",
    ]) {
      expect({ handle, refusal: handleRefusal(handle, product) }).toEqual({
        handle,
        refusal: "reserved",
      });
    }
  });

  it("refuses the product's name or any part of it as a word, read from what it is given", () => {
    for (const handle of [
      "ultra",
      "agent",
      "yash.ultra",
      "yash.agent",
      "ultr4",
      "u1tra",
      "ua.yash",
      "ultraagent2",
      "ultra.agent",
      "ultr4ag3nt",
      "yash.ultraagent",
    ]) {
      expect({ handle, refusal: handleRefusal(handle, product) }).toEqual({
        handle,
        refusal: "brand",
      });
    }
    // Another product's name is read the same way, from what it is given and not written here.
    expect(handleRefusal("nova", "NovaDesk")).toBe("brand");
    expect(handleRefusal("yash.nd", "NovaDesk")).toBe("brand");
    expect(handleRefusal("ultra", "NovaDesk")).toBeUndefined();
  });

  it("refuses a well-known brand, a bank, an airline or a government word", () => {
    for (const handle of [
      "g00gle",
      "gmai1",
      "apple.store",
      "app1e",
      "amaz0n",
      "paypa1",
      "meta",
      "whatsapp",
      "telegram",
      "outlook",
      "microsoft",
      "hdfc.bank",
      "icici",
      "sbi",
      "westpac",
      "commbank",
      "qantas",
      "air.india",
      "airindia",
      "indigo",
      "emirates",
      "delta",
      "chase",
      "gov",
      "yash.gov",
      "police",
      "tax",
      "irs",
      "ato",
      "uidai",
    ]) {
      expect({ handle, refusal: handleRefusal(handle, product) }).toEqual({
        handle,
        refusal: "brand",
      });
    }
    // A brand that is also a common first name is refused only as the whole handle.
    expect(handleRefusal("delta.goodrem", product)).toBeUndefined();
    expect(handleRefusal("chase.smith", product)).toBeUndefined();
  });

  it("refuses an offensive word read the same way, and leaves names that only contain one", () => {
    expect(handleRefusal("yoshita.sh1t", product)).toBe("offensive");
    expect(handleRefusal("d1ck", product)).toBe("offensive");
    expect(handleRefusal("a55", product)).toBe("offensive");
    expect(handleRefusal("fu.ck", product)).toBe("offensive");
    expect(handleRefusal("f0ck.f4ce", product)).toBeUndefined();
    for (const name of [
      "yash",
      "yash.sharma",
      "yash2",
      "dickson",
      "cassandra",
      "yoshita",
      "joe",
      "hannah",
      "teamura",
      "helena",
      "infanta",
      "rooty",
      "agenta",
    ]) {
      expect({ name, refusal: handleRefusal(name, product) }).toEqual({
        name,
        refusal: undefined,
      });
    }
  });

  it("never makes a word pair the rules refuse", () => {
    const refused = [];
    for (let one = 0; one < 32; one += 1) {
      for (let two = 0; two < 32; two += 1) {
        const pair = wordPairHandle(new Uint8Array([one, two]));
        if (handleRefusal(pair, product) !== undefined) refused.push(pair);
      }
    }
    expect(refused).toEqual([]);
  });

  it("reads what they asked for: their words, a whole address, spaces as dots", () => {
    expect(requestedHandle("yashsharma")).toBe("yashsharma");
    expect(requestedHandle("Yash Sharma")).toBe("yash.sharma");
    expect(requestedHandle("yash-sharma")).toBe("yash.sharma");
    expect(requestedHandle("yashsharma.ua@mail.example.com")).toBe(
      "yashsharma"
    );
    expect(requestedHandle("yashsharma@mail.example.com")).toBe("yashsharma");
    expect(requestedHandle("  Renée ")).toBe("renee");
    // Anything else is left for the rules to refuse, never quietly dropped.
    expect(handleRefusal(requestedHandle("yash!"), product)).toBe("characters");
  });
});

describe("a clash (AMH2)", () => {
  it("is offered the smallest free number from 2, kept within 30 characters", () => {
    expect(smallestFreeNumber("yash", [])).toBe(2);
    expect(smallestFreeNumber("yash", ["yash", "yash2", "yash4"])).toBe(3);
    expect(smallestFreeNumber("yash", ["yash", "yashsharma", "yash2x"])).toBe(
      2
    );
    expect(numberedHandle("yash", 2)).toBe("yash2");
    expect(numberedHandle("a".repeat(30), 12)).toBe(`${"a".repeat(28)}12`);
    expect(numberedHandle("yash.sharma.", 2)).toBe("yash.sharma2");
  });
});

describe("the address it makes, and knows as its own (AMH1, AMH6)", () => {
  it("is <handle>.ua, read back with a reply tag, and the old random form still read", () => {
    expect(localPartOfHandle("yash")).toBe("yash.ua");
    expect(handleOfLocalPart("yash.sharma.ua")).toBe("yash.sharma");
    expect(handleOfLocalPart("yash.abcdefghjk")).toBeUndefined();
    const domain = "mail.example.com";
    expect(localPartOn(`yash.ua@${domain}`, domain)).toBe("yash.ua");
    expect(localPartOn(`Yash.Sharma.UA@${domain}`, domain)).toBe(
      "yash.sharma.ua"
    );
    expect(localPartOn(`yash.ua+k7m2p9qa@${domain}`, domain)).toBe("yash.ua");
    expect(replyTagOn(`yash.ua+k7m2p9qa@${domain}`, domain)).toBe("k7m2p9qa");
    // An address made before (AM1) keeps receiving (AMH6).
    expect(localPartOn(`yash.abcdefghjk@${domain}`, domain)).toBe(
      "yash.abcdefghjk"
    );
    // Not ours: a role, a handle the rules refuse, too long, or another domain.
    expect(localPartOn(`admin@${domain}`, domain)).toBeUndefined();
    expect(localPartOn(`ua@${domain}`, domain)).toBeUndefined();
    expect(localPartOn(`yo.ua@${domain}`, domain)).toBeUndefined();
    expect(
      localPartOn(`${"a".repeat(31)}.ua@${domain}`, domain)
    ).toBeUndefined();
    expect(localPartOn("yash.ua@other.example.com", domain)).toBeUndefined();
  });
});
