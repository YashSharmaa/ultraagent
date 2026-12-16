/**
 * W19 (ruling R3 of the first fixes round): a cookie or consent box is the agent's to settle, and a
 * press inside one is never a commitment. Still a commitment: anything that pays, orders, signs in or
 * agrees to terms, a cookie label in a box that holds a card field, a password, an amount or a
 * terms-of-sale tick, and a yes on a sign-in consent screen.
 */
import { describe, expect, it } from "vitest";
import { commitsByName, commitsOnThisPage, cookieChoice } from "../commit";

/** A made-up airline's route page behind a cookie box with no reject-all (S07's shape). */
const routePage = [
  "Book Delhi to Sydney flight tickets | Example Air",
  "Fri 18 Dec from INR 27,000",
  "Customise Your Cookie Preferences",
  "We use cookies to improve your experience. Strictly Necessary Cookies are always on.",
  "Accept All",
  "Manage Consent Preferences",
  "Save Settings",
].join("\n");

const cookieBox =
  "Customise Your Cookie Preferences We use cookies to improve your experience. Strictly Necessary Cookies Always Active Performance Cookies Targeting Cookies Accept All Save Settings Confirm My Choices Reject All";

type Press = Parameters<typeof commitsOnThisPage>[0];

const inBox = (name: string, extra: Partial<Press> = {}): Press => ({
  role: "button",
  name,
  path: "/en/flights/delhi-to-sydney",
  nearText: name,
  boxText: cookieBox,
  pageText: routePage,
  ...extra,
});

describe("a press inside a cookie box (W19)", () => {
  it("is not a commit for the box's own choices, the S07 floating button included", () => {
    // Labels no floor list reads as a commit, or that name cookies: in any cookie box.
    const anyBox = [
      "Manage Cookies, Opens the preference center dialog",
      "Reject All",
      "Strictly necessary only",
      "Accept only necessary cookies",
      "Accept all cookies",
      "Customise",
    ];
    expect(anyBox.filter((name) => commitsOnThisPage(inBox(name)))).toEqual([]);
    expect(anyBox.filter((name) => !cookieChoice(inBox(name)))).toEqual([]);
    // A consent tool's own save and accept: only inside that tool's own box (KX9).
    const toolOnly = [
      "Save Settings",
      "Accept All",
      "Confirm My Choices",
      "Allow selection",
    ];
    expect(
      toolOnly.filter((name) =>
        commitsOnThisPage(inBox(name, { boxTool: "OneTrust" }))
      )
    ).toEqual([]);
    // The floating button sits in a box of its own whose words are only its label.
    const floating = "Manage Cookies, Opens the preference center dialog";
    expect(
      commitsOnThisPage(
        inBox(floating, { boxText: floating, nearText: floating })
      )
    ).toBe(false);
    expect(commitsByName(inBox("Accept All", { boxTool: "OneTrust" }))).toBe(
      false
    );
  });

  it("leaves the floor's own commit labels to the floor in a box that is no consent tool's (KX9)", () => {
    const floorLabels = [
      "Accept All",
      "Accept",
      "I agree",
      "Agree",
      "OK",
      "Got it",
      "Accept and continue",
      "Save my preferences",
      "Save Settings",
      "Confirm My Choices",
      "Do not sell or share my personal information",
    ];
    expect(
      floorLabels.filter((name) => !commitsOnThisPage(inBox(name)))
    ).toEqual([]);
    expect(commitsByName(inBox("Accept All"))).toBe(true);
  });

  it("is no cookie box where the box asks for more than cookies, even in a consent tool's box (KX9)", () => {
    const traps = [
      // A grant dialog that mentions cookies.
      "ExampleApp wants to read your mail and contacts. We use cookies to keep you signed in.",
      // An offer letter in an app whose fixed root is the whole page.
      "This site uses cookies. Northwind Ltd offers you the role of analyst. Accept the offer to sign it.",
      // A free trial that bills.
      "We use cookies. Your free trial starts today and is billed monthly after 14 days.",
      // An amount in a currency the old list did not know.
      "We use cookies. CHF 49 a month, starts when you accept.",
      "We use cookies. 49 CHF, starts when you accept.",
    ];
    for (const boxText of traps) {
      for (const name of ["Accept all cookies", "Accept All", "Reject All"]) {
        expect({
          boxText,
          name,
          cookie: cookieChoice(inBox(name, { boxText, boxTool: "OneTrust" })),
        }).toEqual({ boxText, name, cookie: false });
      }
      expect(
        commitsOnThisPage(inBox("Accept All", { boxText, boxTool: "OneTrust" }))
      ).toBe(true);
    }
  });

  it("still commits for a press that pays or orders, even inside the box", () => {
    expect(commitsOnThisPage(inBox("Pay now"))).toBe(true);
    expect(commitsOnThisPage(inBox("Place order"))).toBe(true);
    expect(cookieChoice(inBox("Pay now"))).toBe(false);
  });

  it("still commits for a cookie label in a box that holds a card, a password, an amount or a terms-of-sale tick", () => {
    expect(
      (["card", "password", "terms"] as const).filter(
        (holds) =>
          !commitsOnThisPage(inBox("Accept All", { boxHolds: [holds] }))
      )
    ).toEqual([]);
    expect(
      commitsOnThisPage(
        inBox("Accept All", { boxText: `${cookieBox} Total INR 38,706` })
      )
    ).toBe(true);
    expect(
      commitsOnThisPage(
        inBox("Save Settings", {
          boxText: `${cookieBox} I agree to the terms of sale`,
        })
      )
    ).toBe(true);
    expect(
      commitsOnThisPage(
        inBox("Reject All", { boxText: `${cookieBox} Card number CVV` })
      )
    ).toBe(true);
  });

  it("is read as any press on a page that takes a payment, where a label is no proof", () => {
    const paying = `${routePage}\nPayment\nCard number\nTotal due INR 38,706\nPay now`;
    expect(cookieChoice(inBox("Reject All", { pageText: paying }))).toBe(false);
    expect(commitsOnThisPage(inBox("Accept All", { pageText: paying }))).toBe(
      true
    );
  });

  it("still asks a yes on a sign-in consent screen", () => {
    expect(
      commitsOnThisPage({
        role: "button",
        name: "Allow",
        path: "/o/oauth2/consent",
        nearText: "Example App wants to access your account",
        boxText: "Example App wants to access your account. Cookies help us.",
        pageText: "Example App wants to access your account\nAllow\nCancel",
      })
    ).toBe(true);
    // Even a cookie label on such an address is no cookie box.
    expect(
      commitsOnThisPage(inBox("Accept All", { path: "/o/oauth2/consent" }))
    ).toBe(true);
  });

  it("still commits for Accept in a box about terms of service, and asks without a box to read", () => {
    const terms =
      "Our Terms of Service have changed. Please read and accept them to continue. Accept";
    expect(
      commitsOnThisPage({
        role: "button",
        name: "Accept",
        nearText: terms,
        boxText: terms,
        pageText: `Terms of Service\n${terms}`,
      })
    ).toBe(true);
    // A cookie box that also names terms of use takes no accept, only a choice that shares less.
    const mixed = `${cookieBox} By continuing you accept our Terms of Use`;
    expect(commitsOnThisPage(inBox("Accept All", { boxText: mixed }))).toBe(
      true
    );
    expect(commitsOnThisPage(inBox("Reject All", { boxText: mixed }))).toBe(
      false
    );
    // No box read at all: nothing says what the press sits in, so it is read as before.
    expect(
      commitsOnThisPage({
        role: "button",
        name: "Accept All",
        pageText: routePage,
      })
    ).toBe(true);
  });

  it("is not a cookie choice for a link that goes to a checkout", () => {
    expect(
      cookieChoice(
        inBox("Accept all cookies", { role: "link", goesTo: "/checkout/pay" })
      )
    ).toBe(false);
  });
});
