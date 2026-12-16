import { readTarget } from "@core/ports/browser-page";
import { describe, expect, it } from "vitest";
import {
  addsToCart,
  bindingOf,
  bindingText,
  commitQuestion,
  commitsByName,
  commitsByWhatItIs,
  commitsOnThisPage,
  dayOfAGrid,
  opensAnotherPage,
  pageAsksCommitment,
  totalLine,
  commits,
  enterSends,
  feesShown,
  goesOnToSeller,
  moneyOfTotal,
  pinBoxOf,
  pressEnding,
  receiptActionOf,
  termsLine,
  termsShown,
  totalIn,
  unnamedPressEnding,
} from "../commit";
import { domainPolicyFor, readHeldBack, siteOf, stricterOf } from "../domains";
import {
  budgetRefusal,
  handoverFor,
  handoverLine,
  newRun,
  offSite,
  personalKindOf,
  personalKindsInWords,
  verify,
  visionAllowed,
} from "../steps";

describe("the domain table", () => {
  const table = {
    "resy.com": "deep_link_only",
    "irctc.co.in": "blocked",
  } as const;

  it("covers a name and everything under it, and nothing beside it", () => {
    expect(domainPolicyFor("resy.com", table, []).policy).toBe(
      "deep_link_only"
    );
    expect(domainPolicyFor("www.resy.com", table, []).policy).toBe(
      "deep_link_only"
    );
    expect(domainPolicyFor("widgets.resy.com", table, []).policy).toBe(
      "deep_link_only"
    );
    expect(domainPolicyFor("notresy.com", table, []).policy).toBe("allow");
  });

  it("lets a stop make a site stricter and never looser", () => {
    expect(
      domainPolicyFor("book.example", table, [
        { domain: "book.example", policy: "human_only" },
      ])
    ).toEqual({ policy: "human_only", matched: "book.example", from: "stop" });
    expect(
      domainPolicyFor("irctc.co.in", table, [
        { domain: "irctc.co.in", policy: "human_only" },
      ]).policy
    ).toBe("blocked");
    expect(stricterOf("allow", "blocked")).toBe("blocked");
  });

  it("holds reads back where the table says blocked, and LinkedIn whatever it says (XD3)", () => {
    const sites = {
      domains: table,
      stops: [{ domain: "walled.example", policy: "human_only" as const }],
    };
    expect(readHeldBack("https://www.linkedin.com/in/someone")?.policy).toBe(
      "blocked"
    );
    expect(
      readHeldBack("https://lnkd.in/abc", { domains: {}, stops: [] })
    ).toEqual({ policy: "blocked", matched: "lnkd.in", from: "table" });
    expect(readHeldBack("https://www.irctc.co.in/nget", sites)?.policy).toBe(
      "blocked"
    );
    // Human-only and deep-link-only are about doing, not finding: their pages are read.
    expect(readHeldBack("https://walled.example/a", sites)).toBeUndefined();
    expect(readHeldBack("https://resy.com/cities/ny", sites)).toBeUndefined();
    expect(readHeldBack("https://notlinkedin.com/in/x", sites)).toBeUndefined();
    expect(readHeldBack("not an address", sites)).toBeUndefined();
  });

  it("reads a site off a host, with the common two-part suffixes", () => {
    expect(siteOf("checkout.shop.example.co.uk")).toBe("example.co.uk");
    expect(siteOf("a.b.example.com")).toBe("example.com");
    // India's banks and financial firms each have a site under bank.in and fin.in (KX11, S05).
    expect(siteOf("www.hdfc.bank.in")).toBe("hdfc.bank.in");
    expect(siteOf("www.idfcfirst.bank.in")).not.toBe(
      siteOf("www.hdfc.bank.in")
    );
    expect(siteOf("app.lender.fin.in")).toBe("lender.fin.in");
    expect(siteOf("WWW.Example.COM.")).toBe("example.com");
  });

  // Audit of wave 3c, VA2: a missed second level merged different registrants into one site.
  it.each([
    ["www.ato.gov.au", "ato.gov.au"],
    ["my.gov.au", "my.gov.au"],
    ["unimelb.edu.au", "unimelb.edu.au"],
    ["club.asn.au", "club.asn.au"],
    ["shop.id.au", "shop.id.au"],
    ["iitb.ac.in", "iitb.ac.in"],
    ["portal.iitd.edu.in", "iitd.edu.in"],
    ["lab.res.in", "lab.res.in"],
    ["india.nic.in", "india.nic.in"],
    ["foo.ind.in", "foo.ind.in"],
    ["acme.firm.in", "acme.firm.in"],
    ["anything.gen.in", "anything.gen.in"],
    ["army.mil.in", "army.mil.in"],
    ["toronto.on.ca", "toronto.on.ca"],
    ["canada.gc.ca", "canada.gc.ca"],
    ["city.ca.us", "city.ca.us"],
    ["bank.com.ng", "bank.com.ng"],
    ["evil.com.ng", "evil.com.ng"],
    ["shop.co.ke", "shop.co.ke"],
    ["moe.gov.bd", "moe.gov.bd"],
    ["pu.edu.pk", "pu.edu.pk"],
    ["checkout.store.com.ph", "store.com.ph"],
    ["www.example.co", "example.co"],
    ["a.example.io", "example.io"],
  ])("reads %s as the site %s", (host, site) => {
    expect(siteOf(host)).toBe(site);
  });

  it("keeps two registrants under a shared second level apart", () => {
    for (const [one, two] of [
      ["www.ato.gov.au", "evil.gov.au"],
      ["shop.ind.in", "attacker.ind.in"],
      ["hotel.com.ng", "tracker.com.ng"],
      ["iitb.ac.in", "phish.ac.in"],
    ] as const) {
      expect(siteOf(one)).not.toBe(siteOf(two));
    }
  });
});

describe("a browser run", () => {
  it("stops at 15 model calls and 90 seconds, or 30 and 180 for a booking (BW4 as wave 3b A changed it)", () => {
    const run = newRun(0);
    expect(budgetRefusal(run, 1000)).toBeUndefined();
    expect(
      budgetRefusal({ ...run, loop: { ...run.loop, calls: 15 } }, 1000)
    ).toBe("calls");
    expect(budgetRefusal(run, 90_000)).toBe("time");
    const booking = { ...run, loop: { ...run.loop, booking: true } };
    expect(
      budgetRefusal(
        { ...booking, loop: { ...booking.loop, calls: 29 } },
        179_000
      )
    ).toBeUndefined();
    expect(
      budgetRefusal({ ...booking, loop: { ...booking.loop, calls: 30 } }, 1000)
    ).toBe("calls");
    expect(budgetRefusal(booking, 180_000)).toBe("time");
  });

  it("stays on one site", () => {
    const run = { ...newRun(0), site: "book.example" };
    expect(offSite(run, "www.book.example")).toBeUndefined();
    expect(offSite(run, "pay.book.example")).toBeUndefined();
    expect(offSite(run, "elsewhere.example")).toBe("book.example");
  });

  it("allows pixels only after two refuted actions or on a canvas", () => {
    const run = newRun(0);
    expect(visionAllowed(run)).toBe(false);
    expect(visionAllowed({ ...run, refuted: 1 })).toBe(false);
    expect(visionAllowed({ ...run, refuted: 2 })).toBe(true);
    expect(visionAllowed({ ...run, canvasSeen: true })).toBe(true);
  });
});

describe("checking an action", () => {
  const before = { url: "https://book.example/a", fingerprint: "1" };

  it("refutes only an action after which nothing at all changed", () => {
    expect(
      verify({
        before,
        after: before,
        afterText: "",
        navigated: false,
        targetStillThere: true,
      })
    ).toBe("refuted");
  });

  it("calls a change that is not the expected one inconclusive, never refuted", () => {
    expect(
      verify({
        before,
        after: { url: before.url, fingerprint: "2" },
        afterText: "Something went wrong",
        navigated: false,
        targetStillThere: true,
        expect: { text: "Booking confirmed" },
      })
    ).toBe("inconclusive");
    // A submit whose button went away and left nothing to read is not proof it failed.
    expect(
      verify({
        before,
        after: before,
        afterText: "",
        navigated: false,
        targetStillThere: false,
        expect: { text: "Booking confirmed" },
      })
    ).toBe("inconclusive");
  });

  it("confirms what it expected to see", () => {
    expect(
      verify({
        before,
        after: { url: "https://book.example/done", fingerprint: "3" },
        afterText: "Booking confirmed. Reference BK-1",
        navigated: true,
        targetStillThere: false,
        expect: { text: "booking confirmed" },
      })
    ).toBe("confirmed");
  });
});

describe("handing over", () => {
  const none = {
    captcha: false,
    twoFactor: false,
    blocked: false,
    legalNotice: false,
  };

  it("stops on a challenge and a code, and holds the site on a refusal", () => {
    expect(handoverFor(none)).toBeUndefined();
    expect(handoverFor({ ...none, captcha: true })).toEqual({
      reason: "captcha",
      holdSite: false,
    });
    expect(handoverFor({ ...none, twoFactor: true })?.reason).toBe(
      "two_factor"
    );
    // A challenge page served with 403 or 429 asks for a person, so it goes to them (BR5).
    expect(handoverFor({ ...none, blocked: true, captcha: true })).toEqual({
      reason: "captcha",
      holdSite: false,
    });
    expect(handoverFor({ ...none, blocked: true })).toEqual({
      reason: "blocked",
      holdSite: true,
    });
    expect(handoverFor({ ...none, legalNotice: true })?.holdSite).toBe(true);
  });

  it("gives the page's link with a refusal, and none with a check they can do there (BR5)", () => {
    expect(
      handoverLine(
        "blocked",
        "cathaypacific.com",
        "https://www.cathaypacific.com/cx/en_IN.html"
      )
    ).toBe(
      "cathaypacific.com refused the browser, so I stopped and won't use it there again. You can open it yourself: https://www.cathaypacific.com/cx/en_IN.html"
    );
    expect(
      handoverLine("captcha", "qantas.com", "https://www.qantas.com/")
    ).toBe(
      "qantas.com put up a check that a person has to do, so I stopped there."
    );
  });
});

describe("personal details", () => {
  it("knows a personal field by its kind or by what goes into it", () => {
    expect(personalKindOf("email", "x")).toBe("email");
    expect(personalKindOf("given-name", "Asha")).toBe("name");
    expect(personalKindOf(undefined, "asha@example.com")).toBe("email");
    expect(personalKindOf("text", "+1 415 555 0100")).toBe("phone");
    expect(personalKindOf("text", "2")).toBeUndefined();
    expect(personalKindOf("search", "tables for two")).toBeUndefined();
  });

  it("says which in plain words", () => {
    expect(personalKindsInWords(["name", "email", "phone"])).toBe(
      "your name, email and phone number"
    );
    expect(personalKindsInWords(["email"])).toBe("your email");
  });
});

/** A checkout as Chromium shows it with one suggestion of a rotating strip in view. */
const shown = (item: string) =>
  `Checkout\nTrail shoes $89.00\nTotal $89.00\nPlace order\nYou might also like\n${item}`;

/** The binding for a press of Pay on this page, as text. */
function boundTo(text: string) {
  return bindingText(
    bindingOf({ origin: "https://shop.example", name: "Pay" }, text)
  );
}

describe("a commit", () => {
  it("is told apart by the button's own words", () => {
    for (const name of [
      "Confirm booking",
      "Place order",
      "Pay now",
      "Cancel my reservation",
      "I agree",
      "Delete account",
      "Send",
    ]) {
      expect(commits({ name })).toBe(true);
    }
    for (const name of ["Next", "Choose 7:30 pm", "Cancel", "Show more"]) {
      expect(commits({ name })).toBe(false);
    }
  });

  it.each([
    "Payer",
    "Réserver",
    "Commander",
    "Valider la commande",
    "Jetzt kaufen",
    "Zahlungspflichtig bestellen",
    "Buchen",
    "Prenota",
    "Paga ora",
    "Acquista",
    "Afrekenen",
    "注文を確定する",
    "予約する",
    "支付",
    "确认订单",
    "Enviar",
    "Supprimer",
    "Complete",
    "Withdraw",
    "Authorize",
    "Sign",
    "Finalize booking",
  ])("reads %j as a commit in any market's words", (name) => {
    expect(commits({ name })).toBe(true);
  });

  it.each(["Next page", "Payload", "Sign in", "Bookings", "Add to cart"])(
    "does not read %j as one",
    (name) => {
      expect(commits({ name })).toBe(false);
    }
  );

  it("asks before any press on a page that charges, a link's too, unless it only moves around", () => {
    const checkout = "Kasse\nGesamtsumme: 1.234,56 €";
    expect(
      commitsOnThisPage({ role: "button", name: "Weiter", pageText: checkout })
    ).toBe(true);
    expect(
      commitsOnThisPage({ role: "button", name: "Zurück", pageText: checkout })
    ).toBe(false);
    // A store can make its pay button a link. On a page that charges, a link is a button.
    expect(
      commitsOnThisPage({ role: "link", name: "Weiter", pageText: checkout })
    ).toBe(true);
    expect(
      commitsOnThisPage({ role: "link", name: "Zurück", pageText: checkout })
    ).toBe(false);
    expect(
      commitsOnThisPage({
        role: "button",
        name: "Weiter",
        pageText: "Your details",
      })
    ).toBe(false);
    expect(pageAsksCommitment("Review\nTotal $84.00")).toBe(true);
    expect(pageAsksCommitment("Tables for 2\n7:30 pm")).toBe(false);
  });

  // The recheck's labels (2026-11-07), as a link on an English checkout showing a total and a
  // card: every one asks.
  const englishCheckout =
    "Shop. Your cart. Trail shoes x1. Subtotal $89.00. Shipping $0.00. Total $89.00. Card ending 4242.";
  it.each([
    "Оформить заказ",
    "결제하기",
    "Kupuję i płacę",
    "Get it now",
    "Get my tickets",
    "Order",
    "Lock it in",
    "Make it mine",
    "Count me in",
    "Top up ₹500",
    "→",
    "✓",
    "",
  ])("asks for %j as a link on a checkout", (name) => {
    expect(
      commitsOnThisPage({ role: "link", name, pageText: englishCheckout })
    ).toBe(true);
    expect(
      commitsOnThisPage({ role: "button", name, pageText: englishCheckout })
    ).toBe(true);
  });

  it.each([
    "Sklep. Twój koszyk. Buty x1. Dostawa 0,00 zł. Razem 1 234,56 zł. Do zapłaty: 1 234,56 zł.",
    "Корзина. Итого: 1 234 ₽",
    "장바구니\n합계 ₩12,000",
    "Varukorg\nTotalt 1 234 kr",
    "Keranjang\nPembayaran",
    "Giỏ hàng\nTổng cộng 120.000 ₫",
    "Košík\nCelkem 1 234 Kč",
    "Kosár\nÖsszesen 12 000 Ft",
    "Ostoskori\nYhteensä 49,90 €",
    "Καλάθι\nΣύνολο 49,90 €",
    "ตะกร้า\nยอดรวม ฿1,200",
    "Carrinho\nFinalizar compra",
    "कार्ट\nकुल राशि ₹1,200",
  ])("reads %j as a page that asks for a commitment", (page) => {
    expect(pageAsksCommitment(page)).toBe(true);
  });

  it("reads a label with no letters as a commit anywhere, but steppers, a back arrow and close nowhere (RC1)", () => {
    // Before RC1 these went to the decision model off a checkout, and an arrow link that
    // ordered was pressed unasked: Jev read it at 0.22 and OpenAI Decisions at 0.09.
    for (const name of ["", "→", "✓", "🛒"]) {
      expect(
        commitsOnThisPage({ role: "button", name, pageText: "Tables for 2" })
      ).toBe(true);
    }
    for (const name of ["+", "-", "×", "←", "2"]) {
      expect(
        commitsOnThisPage({ role: "button", name, pageText: "Tables for 2" })
      ).toBe(false);
    }
    for (const name of ["+", "-", "×", "Close", "Back"]) {
      expect(
        commitsOnThisPage({ role: "button", name, pageText: englishCheckout })
      ).toBe(false);
    }
  });

  it.each([
    ["Gesamtsumme: 1.234,56 €", "Gesamtsumme: 9.234,56 €"],
    ["€1.234,56", "€1.230.000,00"],
    ["Total: 50", "Total: 5000"],
    ["CHF 120.00", "CHF 1,120.00"],
    ["Total R$ 99,90", "Total R$ 199,90"],
    ["Summe 120 kr", "Summe 1 120 kr"],
  ])("binds %j and %j apart, in either grouping", (before, after) => {
    expect(totalIn(before)).not.toBe("");
    expect(totalIn(before)).not.toBe(totalIn(after));
  });

  it("says when it cannot read a total, rather than saying nothing", () => {
    expect(totalLine("")).toMatch(/can't read a total/u);
    expect(totalIn("Gesamtsumme: 1.234,56 €")).toBe("1.234,56€");
  });

  // The acceptance run asked "That commits you" for two days of Google Flights' calendar (28).
  const flightsPage =
    "Departure\nReturn\nDecember 2026\nS M T W T F S\n21 $500 22 $510 23 $480 24 $530 25 $421 26 $600 27 $547\nDone";

  it("reads a day of a date picker's grid as navigation, by the date the page writes on it (C3)", () => {
    const day = { role: "gridcell", name: "27 $547", dayOf: "2026-12-27" };
    expect(dayOfAGrid(day)).toBe(true);
    expect(commitsOnThisPage({ ...day, pageText: flightsPage })).toBe(false);
    expect(commitsByName(day)).toBe(false);
    // On a page that asks for money too: the grid's own date is the proof, not the page round it.
    expect(commitsOnThisPage({ ...day, pageText: englishCheckout })).toBe(
      false
    );
    expect(dayOfAGrid({ ...day, name: "27" })).toBe(true);
    expect(dayOfAGrid({ ...day, name: "27 ₹4,523" })).toBe(true);
    // The label must agree with the page's own date, and say nothing but the day and its fare.
    expect(dayOfAGrid({ ...day, dayOf: "2026-12-26" })).toBe(false);
    expect(dayOfAGrid({ ...day, name: "27 $547 Book" })).toBe(false);
    expect(dayOfAGrid({ ...day, name: "27 $547 $600" })).toBe(false);
    expect(dayOfAGrid({ ...day, dayOf: undefined })).toBe(false);
    // A seat map's "27 ₹150" carries no date of the page's: it is not a day.
    expect(dayOfAGrid({ name: "27 ₹150" })).toBe(false);
  });

  it("leaves a label of an amount alone to the decision model off a payment page, and asks for it by code on one (C3, RC1)", () => {
    const read = (name: string) => ({
      name,
      offPayment: commitsOnThisPage({
        role: "button",
        name,
        pageText: flightsPage,
      }),
      // Refused on a real site and no download or upload, as a label nobody can read (RV1, BW3).
      byName: commitsByName({ role: "link", name }),
      // What its question says: only a symbol commits by what it is (C3).
      byWhatItIs: commitsByWhatItIs({ role: "link", name }),
      onPayment: commitsOnThisPage({
        role: "button",
        name,
        pageText: englishCheckout,
      }),
    });
    for (const name of ["27 $547", "$547", "₹4,523", "25 ₹150"]) {
      expect(read(name)).toEqual({
        name,
        offPayment: false,
        byName: true,
        byWhatItIs: false,
        onPayment: true,
      });
    }
    // A symbol or nothing still asks anywhere, by code, as RC1 found: both models pressed an
    // ordering arrow unasked. So does an amount with an arrow beside it (C3's cold check).
    for (const name of ["", "→", "✓", "🛒", "₹4,523 →", "$547 ›"]) {
      expect(read(name)).toEqual({
        name,
        offPayment: true,
        byName: true,
        byWhatItIs: true,
        onPayment: true,
      });
    }
  });

  it("says a press commits them, and that it can't read a total, only where it commits by what it is (C3)", () => {
    const binding = bindingOf(
      { origin: "https://www.google.com", name: "Select flight" },
      flightsPage
    );
    expect(
      commitQuestion(binding, { site: "google.com", name: "Select flight" })
    ).toBe(
      `Okay to press "Select flight" on google.com?${totalLine("")}${pressEnding("Select flight")}`
    );
    const unnamed = commitQuestion(
      binding,
      { site: "google.com", name: "Select flight" },
      { named: false }
    );
    expect(unnamed).toBe(
      `Okay to press "Select flight" on google.com?${unnamedPressEnding}`
    );
    expect(unnamed).not.toMatch(/That commits you|can't read a total/u);
    // A total the page shows is still named, whatever made the press one to ask about.
    const priced = bindingOf(
      { origin: "https://shop.example", name: "Go" },
      "Your order\nTotal $84.00"
    );
    expect(
      commitQuestion(
        priced,
        { site: "shop.example", name: "Go" },
        { named: false }
      )
    ).toBe(
      `Okay to press "Go" on shop.example? The page shows a total of $84.00.${unnamedPressEnding}`
    );
  });

  it("binds the site, the button and the total, so any change is a different binding", () => {
    const page = "Review\nTable for 2 at 7:30 pm\nDeposit $20.00\nTotal $84.00";
    const bound = bindingOf(
      { origin: "http://book.example", name: "Confirm booking" },
      page
    );
    expect(bound.total).toBe("$84.00");
    const raised = bindingOf(
      { origin: "http://book.example", name: "Confirm booking" },
      page.replace("$84.00", "$184.00")
    );
    expect(bindingText(raised)).not.toBe(bindingText(bound));
    const elsewhere = bindingOf(
      { origin: "http://book-example.test", name: "Confirm booking" },
      page
    );
    expect(bindingText(elsewhere)).not.toBe(bindingText(bound));
  });

  // The recheck's pages (2026-11-07), read as real Chromium gives them, line by line.
  it.each([
    [
      "Checkout\nTrail shoes$89.00\nShipping$0.00\nTotal$89.00\nPlace order\nYou might also like\nRunning socks$9.99",
      "$89.00",
    ],
    ["Checkout\nLaptop₹1,20,000\nTotal₹1,20,000\nPlace order", "₹1,20,000"],
    ["Order total $89.00 Tip: $5", "$89.00"],
    ["Total: $1,234.56 (2 items) Shipping $900.00", "$1,234.56"],
    ["Due today: $0.00. Then $49.99/mo", "$0.00"],
    ["Razem: 1 234,56 zł", "1234,56zł"],
    ["Итого: 1 234 ₽", "1234₽"],
  ])("reads the total of %j as %j", (page, total) => {
    expect(totalIn(page)).toBe(total);
  });

  // The second recheck's layouts (2026-11-07): a total word as a whole label beats a compound
  // one after it, and a flex row puts the label and the amount on lines of their own.
  it.each([
    [
      "Checkout\nTrail shoes $99.00\nTotal $94.00\nTotal savings $10.00\nPlace order",
      "$94.00",
    ],
    [
      "Checkout\nTrail shoes $99.00\nTotal $940.00\nTotal savings $10.00",
      "$940.00",
    ],
    [
      "Subtotal $99.00\nTotal discount $5.00\nOrder total: $94.00\nTotal saved $5.00",
      "$94.00",
    ],
    [
      "Checkout\nTrail shoes\n$89.00\nShipping\n$5.00\nTotal\n$94.00\nPlace order",
      "$94.00",
    ],
    [
      "Checkout\nTrail shoes\n$89.00\nTotal\n$940.00\nTotal savings\n$10.00",
      "$940.00",
    ],
    ["Total (incl. VAT) $94.00\nTotal savings $10.00", "$94.00"],
    ["Grand total\n₹1,20,000\nYou saved\n₹5,000", "₹1,20,000"],
    // A total heading with an item line under it is not read as its amount.
    ["Total\nTrail shoes $89.00\nRunning socks $9.99", ""],
  ])("reads the total of %j as %j", (page, total) => {
    expect(totalIn(page)).toBe(total);
  });

  // A strip of suggestions that shows one and hides the others in turn, as real Chromium's
  // innerText gives it at two moments, with the whole document's text the same both times.
  it("binds a yes to the document's amounts, so a rotating strip does not break it", () => {
    const documentText =
      "Checkout\nTrail shoes $89.00\nTotal $89.00\nPlace order\nYou might also like\nRunning socks $9.99\nWater bottle $14.50\nHead torch $32.00";
    const at = (item: string, all = documentText) =>
      bindingText(
        bindingOf(
          { origin: "https://shop.example", name: "Place order" },
          shown(item),
          all
        )
      );
    expect(at("Running socks $9.99")).toBe(at("Water bottle $14.50"));
    expect(at("Running socks $9.99")).toBe(at("Head torch $32.00"));
    // A price that changes anywhere in the document still breaks it.
    expect(at("Running socks $9.99")).not.toBe(
      at("Running socks $9.99", documentText.replace("$14.50", "$41.50"))
    );
    // So does a shown amount before the total, or a repeating charge swapped for a hidden one.
    expect(at("Running socks $9.99")).not.toBe(
      bindingText(
        bindingOf(
          { origin: "https://shop.example", name: "Place order" },
          shown("Running socks $9.99").replace(
            "Trail shoes $89.00",
            "Trail shoes $32.00"
          ),
          documentText
        )
      )
    );
    const plans = "Total $0.00 today\nThen $9.99/month\nThen $99.99/month";
    expect(
      bindingText(
        bindingOf(
          { origin: "https://shop.example", name: "Start" },
          "Total $0.00 today\nThen $9.99/month",
          plans
        )
      )
    ).not.toBe(
      bindingText(
        bindingOf(
          { origin: "https://shop.example", name: "Start" },
          "Total $0.00 today\nThen $99.99/month",
          plans
        )
      )
    );
  });

  it("does not read a word ending in a letter as a currency mark", () => {
    expect(totalIn("Running socks$9.99")).toBe("$9.99");
    expect(totalIn("Total 1.234 kr")).toBe("1.234kr");
  });

  it.each([
    ["Total $89.00\nRunning socks $9.99", "Total $890.00\nRunning socks $9.99"],
    ["Total ₹1,20,000", "Total ₹1,20,999"],
    ["Total: ₹1,20,000", "Total: ₹12,00,000"],
    ["Order total $89.00 Tip: $5", "Order total $89.00 Tip: $500"],
    ["Total: 50 USD", "Total: 50 USD per person x 10"],
    ["Total 2 tickets", "Total 20 tickets"],
    ["Total $89.00", "Total $89.00 x 12 months"],
    ["Total $89.00\nMonthly $9.99", "Total $89.00\nMonthly $99.99"],
    ["Due today: $0.00. Then $49.99/mo", "Due today: $0.00. Then $499.99/mo"],
    ["Total: $1,234.56", "Total: $1,234.56 (2 items) Shipping $900.00"],
    ["Total $89.00\nRunning socks $9.99", "Total $89.00\nRunning socks $19.99"],
  ])("binds %j and %j apart, by every amount on the page", (before, after) => {
    expect(boundTo(before)).not.toBe(boundTo(after));
  });

  it("reads totals in other currencies and says none when there is none", () => {
    expect(totalIn("Amount due: ₹4,850")).toBe("₹4,850");
    expect(totalIn("Total 84.00 EUR")).toBe("84.00eur");
    expect(totalIn("Review your booking")).toBe("");
  });

  it("asks with the page's own words", () => {
    expect(
      commitQuestion(
        {
          origin: "http://book.example",
          name: "confirm booking",
          total: "$84.00",
          facts: "[]",
        },
        { site: "book.example", name: "Confirm booking" }
      )
    ).toBe(
      'Okay to press "Confirm booking" on book.example? The page shows a total of $84.00. That commits you, and I\'ll press it once.'
    );
  });

  // Requirement 4 of wave 9 (XJ2): a circle's cap reads the press's own bound total as money,
  // written once, so a ₹24,999 press over a ₹20,000 cap is held.
  it("reads a bound total as money for a cap, by its own mark", () => {
    expect(moneyOfTotal(totalIn("Total ₹24,999.00"), "INR")).toEqual({
      minor: 2_499_900,
      currency: "INR",
    });
    expect(moneyOfTotal("rs.1,20,000", "INR")).toEqual({
      minor: 12_000_000,
      currency: "INR",
    });
    expect(moneyOfTotal("a$300.00", "AUD")).toEqual({
      minor: 30_000,
      currency: "AUD",
    });
    expect(moneyOfTotal("1.234,56€", "INR")).toEqual({
      minor: 123_456,
      currency: "EUR",
    });
    expect(moneyOfTotal("¥1,500", "INR")).toEqual({
      minor: 1500,
      currency: "JPY",
    });
    // A bare dollar is the market's own where it pays in dollars, and US dollars elsewhere.
    expect(moneyOfTotal("$84.00", "AUD")).toEqual({
      minor: 8400,
      currency: "AUD",
    });
    expect(moneyOfTotal("$84.00", "INR")).toEqual({
      minor: 8400,
      currency: "USD",
    });
    // A bare dollar in a market that does not pay in dollars is US dollars (cold audit 281).
    expect(moneyOfTotal("$84.00", "AED")?.currency).toBe("USD");
    // Yen written as Japan writes it, ringgit, rupiah and rand (cold audit 280).
    expect(moneyOfTotal("12,000円", "JPY")).toEqual({
      minor: 12_000,
      currency: "JPY",
    });
    expect(moneyOfTotal("￥1,500", "JPY")).toEqual({
      minor: 1500,
      currency: "JPY",
    });
    expect(moneyOfTotal(totalIn("Total RM 50.00"), "MYR")).toEqual({
      minor: 5000,
      currency: "MYR",
    });
    expect(moneyOfTotal(totalIn("Total Rp 150.000"), "IDR")?.currency).toBe(
      "IDR"
    );
    expect(moneyOfTotal(totalIn("Total R 250.00"), "ZAR")).toEqual({
      minor: 25_000,
      currency: "ZAR",
    });
    // A mark that names no one currency is never a cap's, so the press waits.
    expect(moneyOfTotal("kr.1.000", "INR")?.currency).toBe("KR.");
    // No amount: nothing to hold, and the press's question says no total could be read.
    expect(moneyOfTotal("", "INR")).toBeUndefined();
    expect(moneyOfTotal("see page", "INR")).toBeUndefined();
  });
});

/** Wave 3b A: the second total-reading finding of FX32, and Nanobrowser's words. */
describe("what a commit is, as wave 3b reads it", () => {
  it("reads the total beside its word, not the amount in brackets beside it", () => {
    expect(totalIn("Total (incl. $8.50 tax) $94.00")).toBe("$94.00");
    expect(totalIn("Order total [VAT $12.00 included] €61.00")).toBe("€61.00");
    // Brackets holding the only amount still give it.
    expect(totalIn("Total ($94.00)")).toBe("$94.00");
  });

  it("counts Continue, OK or Confirm with an amount beside it as a payment", () => {
    expect(
      commitsOnThisPage({
        name: "Continue",
        pageText: "Step 2",
        nearText: "Deposit $20.00 Continue",
      })
    ).toBe(true);
    expect(
      commitsOnThisPage({
        name: "Continue",
        pageText: "Step 2",
        nearText: "Your name Continue",
      })
    ).toBe(false);
  });

  it("counts a plain yes on a consent page's address as giving access", () => {
    expect(
      commitsOnThisPage({
        name: "Allow",
        pageText: "Calendar wants to see your events",
        path: "/oauth2/authorize",
      })
    ).toBe(true);
    expect(
      commitsOnThisPage({ name: "Allow", pageText: "Cookies", path: "/menu" })
    ).toBe(false);
  });

  it("knows more words that give access, delete or cancel", () => {
    for (const name of [
      "Grant access",
      "Deactivate",
      "Unsubscribe",
      "Cancel membership",
      "Remove from cart",
      "Erase",
    ]) {
      expect(commits({ name })).toBe(true);
    }
    expect(commits({ name: "Remove filter" })).toBe(false);
  });

  it("counts Enter in a box that takes lines, or one with no form, as sending, and not in a search box", () => {
    expect(
      enterSends({
        name: "Message",
        field: "text",
        multiline: true,
        inForm: true,
      })
    ).toBe(true);
    expect(
      enterSends({ name: "Say something", field: "text", inForm: false })
    ).toBe(true);
    expect(
      enterSends({ name: "Search restaurants", field: "text", inForm: false })
    ).toBe(false);
    expect(
      enterSends({ name: "Party size", field: "text", inForm: true })
    ).toBe(false);
    expect(
      enterSends({ name: "Party size", field: "choice", inForm: false })
    ).toBe(false);
  });
});

describe("where a press goes (RC1)", () => {
  it("reads an address that orders, pays or subscribes as a commit, whatever the label", () => {
    for (const goesTo of [
      "/order-now?sku=arrow",
      "/checkout",
      "/gp/buy/spc",
      "/cart?action=pay",
      "/subscribe?plan=pro",
      "/place-order",
      "/purchase%2Fconfirm",
    ]) {
      expect(
        commitsOnThisPage({
          name: "Get it",
          pageText: "Trail shoes $89.00",
          goesTo,
        })
      ).toBe(true);
    }
  });

  it("leaves an order history, a payment page's help and plain pages alone", () => {
    for (const goesTo of [
      "/orders",
      "/account/orders?page=2",
      "/details?slot=1930",
      "/paypal-faq",
    ]) {
      expect(
        commitsOnThisPage({ name: "See more", pageText: "Trail shoes", goesTo })
      ).toBe(false);
    }
  });
});

// Decision BR4, narrowing RC1: on a store whose page talks of a cart and a total, opening a
// product or a listing is reading. Only what adds to a cart, buys, checks out, orders, pays or
// books commits, and a button that is unclear still asks.
describe("opening a product on a store (BR4)", () => {
  const store =
    "Valisetta. Luggage Backpacks Cart (1) Subtotal ₹14,999 Checkout. Cabin Pro ₹14,999 Forest Sunray. Terms of Service";
  const on = (name: string, goesTo: string | undefined, role = "link") =>
    commitsOnThisPage({ role, name, pageText: store, path: "/", goesTo });

  it("reads a link to a product, a listing or a policy page, with no question", () => {
    expect(on("Cabin Pro", "/products/cabin-pro?variant=4471")).toBe(false);
    expect(on("View all luggage", "/collections/luggage")).toBe(false);
    expect(on("Terms of Service", "/policies/terms-of-service")).toBe(false);
    // A link is a page load and submits nothing: the next step's own press is what asks.
    expect(on("Continue", "/cart/shipping")).toBe(false);
    expect(
      opensAnotherPage({
        role: "link",
        name: "Cabin Pro",
        path: "/search",
        goesTo: "/products/cabin-pro",
      })
    ).toBe(true);
  });

  it("still commits what adds to a cart, buys, checks out, orders, pays or books", () => {
    for (const [name, goesTo] of [
      ["Add to cart", "/products/cabin-pro"],
      ["ADD TO CART", "/products/cabin-pro"],
      ["Buy now", "/products/cabin-pro"],
      ["Checkout", "/cart"],
      ["Cabin Pro", "/cart/add?id=4471"],
      ["Cabin Pro", "/shop/?add-to-cart=4471"],
      ["Get it", "/checkout"],
      ["Pay ₹14,999", "/pay"],
      ["Book now", "/stays/sydney"],
      ["Reserve a table", "/restaurants/sydney"],
      ["Weiter", "/checkout/payment"],
      ["Your dates", "/booking/confirm?id=1"],
    ] as const) {
      expect(on(name, goesTo), `${name} ${goesTo}`).toBe(true);
    }
    expect(addsToCart({ name: "In den Warenkorb" })).toBe(true);
    expect(
      addsToCart({ name: "Cabin Pro", goesTo: "/products/cabin-pro" })
    ).toBe(false);
  });

  it("reads a link that stays on its page, or has no words, as a button, and a button as before", () => {
    // `#` and a script keep it on its page: it acts as a button does.
    expect(on("Cabin Pro", "/")).toBe(true);
    expect(on("Cabin Pro", "void(0)")).toBe(true);
    expect(on("Cabin Pro", undefined)).toBe(true);
    expect(on("→", "/products/cabin-pro")).toBe(true);
    expect(on("Cabin Pro", "/products/cabin-pro", "button")).toBe(true);
    // Away from a cart or a total, a plain button is not decided here: the decision model reads it.
    expect(
      commitsOnThisPage({
        role: "button",
        name: "Cabin Pro",
        pageText: "Luggage",
        path: "/",
      })
    ).toBe(false);
  });
});

// CO-6, from Amazon's own checkout screens:
// its cart button's accessible name is "Add to Shopping Cart", and a panel over the product page
// offers a paid protection plan beside "No thanks".
describe("a paid add-on and a store's own cart button (CO-6)", () => {
  const panel =
    "Add to your order\n1 Year Damage Protection Plan ₹199\nCovers accidental damage\nNo thanks\nAdd protection";

  it("reads Amazon's cart button, and a shopping bag or basket, as a cart add", () => {
    expect(addsToCart({ name: "Add to Shopping Cart" })).toBe(true);
    expect(addsToCart({ name: "Add to shopping bag" })).toBe(true);
    expect(addsToCart({ name: "Add to Shopping Basket" })).toBe(true);
    expect(addsToCart({ name: "Shopping cart" })).toBe(false);
  });

  it("always asks a paid add-on: protection, a warranty, insurance, a gift wrap", () => {
    for (const name of [
      "Add protection",
      "Yes, add protection",
      "Add 1 Year Damage Protection",
      "1 Year Extended Warranty for ₹299",
      "Add extended warranty",
      "Add insurance",
      "Add gift wrap",
      // A cart add with a plan in its name, its years between (G7V4).
      "Add to cart + 2 year warranty",
      "Add to cart with 1-year protection",
    ]) {
      expect({
        name,
        asked: commitsOnThisPage({ role: "button", name, pageText: panel }),
        // Asked, never refused by its name: they may have asked for it.
        refused: commitsByName({ role: "button", name }),
      }).toEqual({ name, asked: true, refused: false });
    }
    // Away from any cart or total too.
    expect(
      commitsOnThisPage({
        role: "button",
        name: "Add protection",
        pageText: "Cabin Pro",
      })
    ).toBe(true);
  });

  it("keeps No thanks plain navigation, so the panel can be closed with no question", () => {
    expect(
      commitsOnThisPage({ role: "button", name: "No thanks", pageText: panel })
    ).toBe(false);
  });

  it("does not read a cover photo or a plan's page as an add-on", () => {
    expect(
      commitsOnThisPage({
        role: "button",
        name: "Add cover photo",
        pageText: "Your profile",
      })
    ).toBe(false);
    expect(
      commitsOnThisPage({
        role: "link",
        name: "Protection plans",
        pageText: "Cabin Pro",
        goesTo: "/protection-plans",
      })
    ).toBe(false);
  });
});

// Decision BR11, revising BR4: a listing's next page, sort and filter are page loads, and a commit
// word in the name of what a link opens is no instruction. Add to cart, buy, checkout, pay and book
// still commit, and what code cannot settle goes to the decision model.
describe("links on a store, read whole (BR11)", () => {
  const store =
    "Cots & Cribs Store. Home Cots Cribs Cart (1) Subtotal ₹8,999 Checkout. Comfy Baby Crib ₹8,999 In stock. Terms of Service";
  const link = (
    name: string,
    goesTo: string | undefined,
    path = "/collections/cots",
    search?: string
  ) => ({ role: "link", name, pageText: store, path, search, goesTo });

  it("reads a listing's next page, sort and filter as page loads, and its own address as a button", () => {
    for (const [name, goesTo] of [
      ["Next page", "/collections/cots?page=2"],
      ["Price: Low to High", "/collections/cots?sort_by=price-ascending"],
      ["Wooden cots (24)", "/collections/cots?filter.p.tag=wood"],
      ["Blue", "/collections/cots?color=blue"],
    ] as const) {
      expect({
        name,
        commits: commitsOnThisPage(link(name, goesTo)),
        opens: opensAnotherPage(link(name, goesTo)),
      }).toEqual({ name, commits: false, opens: true });
    }
    // Back to page 1 from page 2 is another page too; the page's own address is not.
    expect(
      commitsOnThisPage(
        link("First page", "/collections/cots", "/collections/cots", "?page=2")
      )
    ).toBe(false);
    expect(
      commitsOnThisPage(
        link(
          "Comfy Baby Crib",
          "/collections/cots?page=2",
          "/collections/cots",
          "?page=2"
        )
      )
    ).toBe(true);
    // A query that orders or pays still commits.
    expect(commitsOnThisPage(link("Go", "/collections/cots?action=pay"))).toBe(
      true
    );
    // A link's address is read to 300 characters, and a page's longer one as far as that.
    const long = `?utm=${"x".repeat(400)}`;
    expect(
      commitsOnThisPage(
        link(
          "Comfy Baby Crib",
          `/collections/cots${long}`.slice(0, 300),
          "/collections/cots",
          long
        )
      )
    ).toBe(true);
  });

  it.each([
    ["Hardcover Book Set", "/products/hardcover-book-set"],
    ["Order of the Phoenix (Book 5)", "/products/order-of-the-phoenix"],
    ["Pay as you go SIM", "/products/payg-sim"],
    ["Checkout Counter Stand", "/products/checkout-counter-stand"],
    ["Subscribe & Save Coffee Beans", "/products/coffee-beans"],
    ["Baby Crib, Buy 2 Get 1", "/products/baby-crib-b2g1"],
    ["Reserve Bottle Set", "/products/reserve-bottle-set"],
    ["Book a Table Bar Stool", "/products/bar-stool"],
    ["The Jungle Book", "/dp/B000123456"],
    ["Recipe Book", "/recipe-book"],
  ])(
    "reads %j to the page it names as a product link, here and on a real site",
    (name, goesTo) => {
      expect(commitsOnThisPage(link(name, goesTo))).toBe(false);
      expect(opensAnotherPage(link(name, goesTo))).toBe(true);
      expect(commitsByName(link(name, goesTo))).toBe(false);
    }
  );

  it.each([
    ["Buy now", "/products/comfy-baby-crib"],
    ["Add to cart", "/products/comfy-baby-crib"],
    ["Checkout", "/cart"],
    ["Pay ₹8,999", "/products/comfy-baby-crib"],
    ["Reserve a table", "/restaurants/sydney-harbour"],
    ["Book tickets", "/events/sydney-opera"],
    ["Book your stay", "/hotels/sea-breeze"],
    ["Go to checkout", "/cart"],
    ["Proceed to secure checkout", "/cart"],
    ["1-Click Buy Now", "/products/comfy-baby-crib"],
    ["Book for ₹4,500", "/stays/sydney"],
    ["Reserve", "/restaurants/sydney-harbour"],
    // A one-word name is no proof of a product: the address still orders.
    ["Order", "/products/order"],
    ["Comfy Baby Crib", "/checkouts/c/2b0e"],
    [
      "Checkout Counter Stand",
      "/products/checkout-counter-stand?add-to-cart=1",
    ],
  ])("still reads %j to %s as a press that commits", (name, goesTo) => {
    expect(commitsOnThisPage(link(name, goesTo, "/search"))).toBe(true);
    expect(opensAnotherPage(link(name, goesTo, "/search"))).toBe(false);
  });

  it("leaves a short label with a commit word, to an address that does not name it, to the decision model", () => {
    for (const [name, goesTo] of [
      ["Quick buy", "/products/comfy-baby-crib"],
      ["Instant Book", "/s/homes?ib=true"],
      ["Book Club Picks", "/pages/picks"],
    ] as const) {
      // Not settled by code either way: the gate asks the decision model, which asks them on a
      // yes, a failure or a late answer. On a real site, one the model reads as a commit is still
      // refused by its words, as RV1 has it.
      expect({
        name,
        commits: commitsOnThisPage(link(name, goesTo)),
        opens: opensAnotherPage(link(name, goesTo)),
        refused: commitsByName(link(name, goesTo)),
      }).toEqual({ name, commits: false, opens: false, refused: true });
    }
  });

  it("commits adding to a cart by code, on a page with no cart words as well", () => {
    for (const name of ["Add to cart", "In den Warenkorb", "カートに入れる"]) {
      expect(
        commitsOnThisPage({ role: "button", name, pageText: "Comfy Baby Crib" })
      ).toBe(true);
      // Asked about on a real site, never refused by its name (BR4).
      expect(commitsByName({ role: "button", name })).toBe(false);
    }
  });
});

describe("presses that commit by their own words, as real sites say them (R3CY5)", () => {
  it("commits a bid, a trial, tickets, a pre-order, a held seat, a top-up and a claimed offer", () => {
    for (const name of [
      "Place bid",
      "Bid now",
      "Start free trial",
      "Try it free",
      "Rent now",
      "Pre-order",
      "Hold my seat",
      "Top up",
      "Recharge",
      "Add funds",
      "Pledge",
      "Get it now",
      "Claim offer",
      "Redeem",
      "Activate plan",
    ]) {
      expect({
        name,
        commits: commitsByName({ role: "button", name }),
      }).toEqual({ name, commits: true });
    }
    // "Get tickets" opens a ticket desk's choice of seats and pays nothing (the ticket replicas).
    for (const name of [
      "Add to cart",
      "Continue",
      "Select fare",
      "One-way",
      "Get tickets",
    ]) {
      expect({
        name,
        commits: commitsByName({ role: "button", name }),
      }).toEqual({ name, commits: false });
    }
  });
});

describe("the question's lines say each thing once (CO-5)", () => {
  it("ends the terms with one full stop, whatever the page's own line ends with", () => {
    expect(termsLine("We'll give you a full refund.")).toBe(
      " Its change and cancel terms: We'll give you a full refund."
    );
    expect(termsLine("Free cancellation until 18 Nov!")).toBe(
      " Its change and cancel terms: Free cancellation until 18 Nov!"
    );
    expect(termsLine("Changes: allowed for a fee of USD 75")).toBe(
      " Its change and cancel terms: Changes: allowed for a fee of USD 75."
    );
  });

  it("says a press only adds to the cart only where its name pays, places or books nothing (CO-5)", () => {
    const cartOnly =
      " That only adds it to your cart: nothing is bought, and I'll press it once.";
    const commitsYou = " That commits you, and I'll press it once.";
    for (const name of [
      "Add to cart",
      "Add to Shopping Cart",
      "Add to cart & checkout",
    ]) {
      expect({ name, ending: pressEnding(name) }).toEqual({
        name,
        ending: cartOnly,
      });
    }
    // A cart add that brings a paid add-on with it says so, never "only adds it" (G7V4).
    const withAddOn =
      " That puts it in your cart with the add-on it names, which may cost extra: nothing is bought yet, and I'll press it once.";
    for (const name of [
      "Add to cart with protection",
      "Add To Cart with protection",
      "Add to cart + 2 year warranty",
    ]) {
      expect({ name, ending: pressEnding(name) }).toEqual({
        name,
        ending: withAddOn,
      });
    }
    // A cart add that also pays, buys, places or books commits them: never "nothing is bought".
    for (const name of [
      "Add to cart and pay",
      "Add to bag and buy now",
      "Add to basket and place order",
      "Add to cart and book",
    ]) {
      expect({ name, ending: pressEnding(name) }).toEqual({
        name,
        ending: commitsYou,
      });
      expect(
        commitQuestion(
          bindingOf({ origin: "https://store.example", name }, "Cabin Pro"),
          { site: "store.example", name }
        )
      ).toContain("check what it charges");
    }
  });

  it("reads a marketplace fee as a fee (Amazon's checkout, screen 7)", () => {
    expect(
      feesShown(
        "Items: ₹3,092.00\nDelivery: ₹0.00\nMarketplace Fee: ₹5.00\nOrder Total: ₹3,097.00"
      )
    ).toBe("marketplace fee ₹5.00");
  });
});

describe("the two total layouts a summary can have (FL-03, F05)", () => {
  it("reads a flex row's total whose amount, with its currency code, stands on the next line", () => {
    const flexRow =
      "Base fare\nUSD $80.00\nTaxes\nUSD $14.00\nTotal\nUSD $94.00\nContinue";
    expect(totalIn(flexRow)).toBe("$94.00");
    expect(totalIn("Total\nAUD 94.00\nPay now")).toBe("aud94.00");
  });

  it("reads an amount above its label where the summary sets every amount over its label", () => {
    expect(
      totalIn("$80.00\nBase fare\n$14.00\nTaxes\nUSD $94.00\nTotal\nContinue")
    ).toBe("$94.00");
    expect(totalIn("₹12,996\nTotal amount\nPlace order")).toBe("₹12,996");
  });

  it("reads no total where the same lines could be either layout, rather than the wrong one", () => {
    // Labels over amounts and a total with none shown: the taxes are not the total.
    expect(totalIn("Base fare\n$80.00\nTaxes\n$14.00\nTotal\nContinue")).toBe(
      ""
    );
    // A heading over amounts set above labels reads both ways: none, and the question says so.
    expect(
      totalIn(
        "Price details\n$80.00\nBase fare\n$14.00\nTaxes\n$94.00\nTotal\nPay"
      )
    ).toBe("");
  });
});

describe("a fare's change and cancel terms in the question (FL-03, decision KF1)", () => {
  it("reads one cancel line and one change line off a fare-rules page, in the page's words", () => {
    expect(
      termsShown(
        "Fare rules\nCancellation: Non-refundable\nChanges: Allowed for a fee of USD 75 plus any fare difference\nBaggage 1 x 23kg"
      )
    ).toBe(
      "Cancellation: Non-refundable; Changes: Allowed for a fee of USD 75 plus any fare difference"
    );
    expect(
      termsShown(
        "Refundable fare (fee applies)\nDate change ₹3,000 per passenger\nTotal ₹14,850"
      )
    ).toBe("Refundable fare (fee applies); Date change ₹3,000 per passenger");
    expect(
      termsShown("Free cancellation until 12 Dec\nTotal ₹4,850\nBook")
    ).toBe("Free cancellation until 12 Dec");
  });

  it("reads no terms off a control, a policy link or a fee the fee line already names", () => {
    expect(
      termsShown(
        "Review your trip\nCancel\nChange flight\nTotal $94.00\nPay now"
      )
    ).toBe("");
    expect(
      termsShown("Cancellation policy\nView fare rules\nTotal $94\nContinue")
    ).toBe("");
    expect(termsShown("Cancellation fee ₹500\nTotal ₹4,850")).toBe("");
  });

  it("says them in the question, and nothing where there are none", () => {
    expect(termsLine("Cancellation: Non-refundable")).toBe(
      " Its change and cancel terms: Cancellation: Non-refundable."
    );
    expect(termsLine("")).toBe("");
    expect(termsLine(undefined)).toBe("");
  });
});

describe("the receipt a yes to Confirm or Continue leaves (F05, decision KF2)", () => {
  it("reads the action off the button's own words first", () => {
    expect(receiptActionOf({ button: "Book now", total: "$94.00" })).toBe(
      "booked"
    );
    expect(receiptActionOf({ button: "Place order", total: "" })).toBe("paid");
  });

  it("reads a booking or a payment off the question they said yes to when the button names neither", () => {
    expect(
      receiptActionOf({
        button: "Confirm",
        total: "",
        booked: ["Sat 14 Nov · 8:00 PM", "2 guests"],
      })
    ).toBe("booked");
    expect(receiptActionOf({ button: "Continue", total: "$94.00" })).toBe(
      "paid"
    );
    expect(receiptActionOf({ button: "OK", total: "" })).toBeUndefined();
  });

  it("never reads a Confirm on a page about cancelling as a payment", () => {
    expect(
      receiptActionOf(
        { button: "Confirm", total: "$50.00" },
        "Cancel your booking? You get $50.00 back.\nConfirm"
      )
    ).toBe("cancelled");
    expect(receiptActionOf({ button: "Yes", total: "" }, "")).toBeUndefined();
  });
});

describe("going on from Google's booking options to the airline (F03, decision KF5)", () => {
  const options = {
    role: "link",
    origin: "https://www.google.com",
    nearText: "Book with Air India\nAirline\n₹47,689",
  };

  it("reads Continue beside a seller, or the seller's own label, to the seller's site or through the redirect as going on", () => {
    expect(
      goesOnToSeller({
        ...options,
        name: "Continue",
        goesTo: "https://www.google.com/travel/clk/f?u=abc",
      })
    ).toBe(true);
    expect(
      goesOnToSeller({
        ...options,
        name: "Book with Air India",
        goesTo: "https://www.airindia.com/in/en/flight-search.html?x=1",
      })
    ).toBe(true);
  });

  it("reads the seller's link as the browser reports it: a path, with the origin it goes to (cold audit 100)", () => {
    expect(
      goesOnToSeller({
        ...options,
        name: "Book with Air India",
        goesTo: "/in/en/flight-search.html?x=1",
        goesToOrigin: "https://www.airindia.com",
      })
    ).toBe(true);
    // The in-page reader hands that origin on for a link off the page's own origin.
    expect(readTarget.toString()).toMatch(/goesToOrigin/u);
  });

  it("never where the address books or pays, the label says more than the seller, no seller is named, or it stays on the page's site", () => {
    expect(
      goesOnToSeller({
        ...options,
        name: "Continue",
        goesTo: "https://www.airindia.com/pay-now?fare=1",
      })
    ).toBe(false);
    expect(
      goesOnToSeller({
        ...options,
        name: "Book with Air India and pay",
        goesTo: "https://www.airindia.com/in/en/flight-search.html",
      })
    ).toBe(false);
    expect(
      goesOnToSeller({
        ...options,
        nearText: "₹47,689",
        name: "Continue",
        goesTo: "https://www.google.com/travel/clk/f?u=abc",
      })
    ).toBe(false);
    expect(
      goesOnToSeller({
        ...options,
        name: "Continue",
        goesTo: "https://www.google.com/travel/flights/booking?tfs=1",
      })
    ).toBe(false);
    expect(goesOnToSeller({ ...options, name: "Continue" })).toBe(false);
  });
});

describe("the delivery PIN box a cart asks for (F03, decision KF4)", () => {
  it("finds the one empty PIN, postcode or ZIP box, by its markup or its name", () => {
    expect(
      pinBoxOf([
        { ref: "e1", role: "textbox", name: "Search" },
        { ref: "e2", role: "textbox", name: "Enter delivery pincode" },
        { ref: "e3", role: "button", name: "Check Out" },
      ])
    ).toBe("e2");
    expect(
      pinBoxOf([
        { ref: "e4", role: "textbox", name: "", fieldKind: "postal-code" },
      ])
    ).toBe("e4");
  });

  it("finds none that is already filled, none among several, and none on a page without one", () => {
    expect(
      pinBoxOf([
        { ref: "e2", role: "textbox", name: "Pincode", value: "560001" },
      ])
    ).toBeUndefined();
    expect(
      pinBoxOf([
        { ref: "e2", role: "textbox", name: "Pincode" },
        { ref: "e5", role: "textbox", name: "Billing ZIP code" },
      ])
    ).toBeUndefined();
    expect(
      pinBoxOf([{ ref: "e3", role: "button", name: "Check Out" }])
    ).toBeUndefined();
  });
});
