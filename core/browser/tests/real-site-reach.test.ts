/**
 * Real-site reach and truthful stages (wave 6, 6D; decisions RR1 to RR6). Pages and labels are the
 * live runs' own: Google Flights' "Oops, something went wrong.", BookMyShow's Cloudflare block,
 * IndiGo's error, Google Hotels' guest stepper, Google Flights' date picker, a cart drawer's
 * "Continue shopping", a terms link on a cart, Myntra's product addresses read off a real listing
 * on 2026-11-09, and the trust floor's cases (GAP-29).
 */
import { describe, expect, it } from "vitest";
import type { PageElement } from "@core/ports/browser";
import {
  accountActionLine,
  accountActionOf,
  commits,
  commitsByName,
  commitsOnThisPage,
  feeLine,
  feesShown,
  nameOnce,
  linesMakeTotal,
  plainNavigation,
  priceLinesIn,
  sameAmount,
  sellerOf,
  showsAmount,
  towardCheckout,
} from "../commit";
import { lastStage } from "../../orchestration/report";
import { inTheirMarket, searchedNearTheBrowser } from "../market-search";
import { passCovers, passVerdict } from "../offer-pass";
import {
  pageVerdict,
  stageOfPage,
  stageOutcomeSchema,
  stageWords,
} from "../stage";

const element = (
  ref: string,
  role: string,
  name: string,
  extra: Partial<PageElement> = {}
): PageElement => ({ ref, role, name, ...extra });

const flightsChrome =
  "Explore\nFlights\nHotels\nVacation rentals\nOne way\n1\nEconomy\nAll filters\nStops\nAirlines\nBags\nPrice\nTimes\nEmissions\nConnecting airports\nDuration";

describe("what a page is (RR1)", () => {
  it("reads Google Flights' error page as an error, whatever its address says was searched", () => {
    expect(
      pageVerdict({
        url: "https://www.google.com/travel/flights?q=Flights%20from%20BLR%20to%20SIN",
        title: "Google Flights - Find Cheap Flight Options & Track Prices",
        text: `${flightsChrome}\nOops, something went wrong.\nReload`,
        elements: [element("e1", "button", "Reload")],
      })
    ).toEqual({ verdict: "error", said: "Oops, something went wrong." });
  });

  it("reads IndiGo's and a server's own error pages as errors", () => {
    expect(
      pageVerdict({
        url: "https://www.goindigo.in/",
        title: "IndiGo",
        text: "Something went wrong. Please try again later.",
      }).verdict
    ).toBe("error");
    expect(
      pageVerdict({
        url: "https://example.travel/",
        title: "Example",
        text: "Search\nFlights",
        status: 503,
      }).verdict
    ).toBe("error");
    expect(
      pageVerdict({
        url: "chrome-error://chromewebdata/",
        title: "www.example.com",
        text: "This site can’t be reached",
      }).verdict
    ).toBe("error");
  });

  it("reads Cloudflare's and Akamai's block pages as blocked, whatever their status", () => {
    expect(
      pageVerdict({
        url: "https://in.bookmyshow.com/explore/movies-bengaluru",
        title: "Attention Required! | Cloudflare",
        text: "Please enable cookies.\nSorry, you have been blocked\nYou are unable to access bookmyshow.com\nWhy have I been blocked?",
      })
    ).toMatchObject({ verdict: "blocked" });
    expect(
      pageVerdict({
        url: "https://www.goindigo.in/",
        title: "Access Denied",
        text: 'Access Denied\nYou don\'t have permission to access "http://www.goindigo.in/" on this server.\nReference #18.6f1d3e17.1731130000.2a1b2c3',
      }).verdict
    ).toBe("blocked");
    expect(
      pageVerdict({
        url: "https://www.zomato.com/",
        title: "zomato.com",
        text: "",
        signals: {
          captcha: false,
          twoFactor: false,
          login: false,
          blocked: true,
          legalNotice: false,
          canvas: false,
        },
      }).verdict
    ).toBe("blocked");
  });

  it("reads a check before the site as a challenge", () => {
    expect(
      pageVerdict({
        url: "https://www.example-tickets.com/",
        title: "Just a moment...",
        text: "Verify you are human by completing the action below.\nexample-tickets.com needs to review the security of your connection before proceeding.",
      }).verdict
    ).toBe("challenge");
  });

  it("reads a search that found nothing, and a blank page, as empty", () => {
    expect(
      pageVerdict({
        url: "https://www.example.travel/hotels?q=goa",
        title: "Hotels in Goa",
        text: "Hotels in Goa\nNo hotels found for your dates. Try changing your search.",
      }).verdict
    ).toBe("empty");
    expect(
      pageVerdict({
        url: "https://www.example.travel/",
        title: "Example",
        text: "",
        elements: [],
      }).verdict
    ).toBe("empty");
  });

  it("never reads a page that only mentions those words as one of them", () => {
    expect(
      pageVerdict({
        url: "https://www.valisetta.example/products/cabin-pro",
        title: "Cabin Pro | Valisetta",
        text: "Cabin Pro\n₹8,999\nAdd to cart\nReviews\nSomething went wrong with the zipper after two weeks, but support fixed it.\nAccess denied to the lounge? Our bags fit every cabin.",
        elements: [element("e1", "button", "Add to cart")],
      }).verdict
    ).toBe("ok");
  });

  it("is never a stage: no 'Stopped at the options' on a block or an error page", () => {
    expect(
      stageOfPage({
        url: "https://in.bookmyshow.com/explore/movies-bengaluru",
        title: "Attention Required! | Cloudflare",
        text: "Sorry, you have been blocked",
        elements: [],
      })
    ).toBeUndefined();
    expect(
      stageOfPage({
        url: "https://www.google.com/travel/flights",
        title: "Google Flights",
        text: `${flightsChrome}\nOops, something went wrong.\nReload`,
        elements: [element("e1", "button", "Reload")],
      })
    ).toBeUndefined();
  });
});

describe("a list of sellers is the options, never a review page (RR2)", () => {
  it("reads Google's booking options as choosing a seller, with no total", () => {
    const stage = stageOfPage({
      url: "https://www.google.com/travel/flights/booking?tfs=abc",
      text: "Booking options\nIndiGo · Qantas\n₹39,404\nBook with IndiGo ₹39,404\nBook with MakeMyTrip ₹41,120\nBook with Cleartrip ₹65,300",
      elements: [
        element("e1", "link", "Book with IndiGo"),
        element("e2", "link", "Book with MakeMyTrip"),
        element("e3", "link", "Book with Cleartrip"),
      ],
    });
    expect(stage).toMatchObject({ stage: "search", total: null });
    expect(
      stageOfPage({
        url: "https://www.google.com/travel/flights/booking?tfs=abc",
        text: "Booking options\n₹39,404\nBook with Air India",
        elements: [element("e1", "link", "Book with Air India")],
      })
    ).toMatchObject({ stage: "search", total: null });
  });

  it('reads Google\'s own seller buttons, which say "Continue to book with", as the options (flight2, XD10)', () => {
    const sellers = [
      "Continue to book with Qatar Airways airline for 77435 Indian rupees",
      "Continue to book with FlightsMojo for 79671 Indian rupees",
      "Continue to book with wego for 79671 Indian rupees",
    ];
    expect(sellers.map(sellerOf)).toEqual([
      "qatar airways",
      "flightsmojo",
      "wego",
    ]);
    expect(sellerOf("Book with Qatar Airways")).toBe("qatar airways");
    expect(
      stageOfPage({
        url: "https://www.google.com/travel/flights/booking?tfs=abc",
        text: "Booking options\nQatar Airways ₹77,435\nFlightsMojo ₹79,671\nwego ₹79,671\nTotal ₹77,435",
        elements: sellers.map((name, at) =>
          element(`e${String(at + 1)}`, "button", name)
        ),
      })
    ).toMatchObject({ stage: "search", total: null });
  });

  it("never calls a product page a review page off an advert tile's price (shop6, XD10)", () => {
    expect(
      stageOfPage({
        url: "https://www.flipkart.com/sony-wh-1000xm5/p/itm2517d207c4dd5",
        title: "SONY WH-1000XM5 Bluetooth Headset | Flipkart",
        text: "SONY WH-1000XM5 Bluetooth Headset\n₹29,990\nTRIGGR Trinity 2 Earbuds 77% 2,999 ₹699 AD\nTotal 2,999₹",
        elements: [
          element("e1", "button", "TRIGGR Trinity 2 Buy now"),
          element("e2", "button", "Add to cart"),
        ],
      })?.stage
    ).not.toBe("review");
  });

  it("still reads one seller's own review page as a review page", () => {
    expect(
      stageOfPage({
        url: "https://www.airindia.com/booking/review",
        text: "Review your trip\nTotal ₹41,200",
        elements: [element("e1", "button", "Book now with free cancellation")],
      })
    ).toMatchObject({ stage: "review", total: "₹41,200" });
    expect(sellerOf("Book now with free cancellation")).toBeUndefined();
    expect(sellerOf("Book with Air India")).toBe("air india");
  });
});

/** A page about money and terms, as Google's hotel page and a store's cart both are. */
const commitPage =
  "Hotel Primo, Baga\n2 adults\nTotal ₹6,600 for 2 nights\nPayment options\nTerms and conditions apply\nSubtotal ₹6,600";

const press = (
  name: string,
  role = "button",
  extra: Partial<Parameters<typeof commitsOnThisPage>[0]> = {}
) => commitsOnThisPage({ role, name, pageText: commitPage, ...extra });

describe("a narrower commit gate (RR5)", () => {
  it.each([
    "Remove adult",
    "Add adult",
    "Add child aged 2 to 11",
    "Increase number of guests",
    "Done. Search for one-way flights from Delhi to Sydney on Friday, December 11, 2026",
    "Done",
    "Friday, December 11, 2026, 39,404 Indian rupees",
    "Dec 12",
    "Sort by: Price low to high",
    "Stops",
    "All filters",
    "Search",
    "Update search",
  ])("presses %j with no question on a page about money", (name) => {
    expect(press(name)).toBe(false);
  });

  it("reads a terms or policy page's link or button as reading, and a ticked box as agreeing", () => {
    const terms = "General Terms and Conditions of Online Sales to Consumers";
    expect(press(terms, "button")).toBe(false);
    expect(press(terms, "link", { goesTo: "#" })).toBe(false);
    expect(press("Return policy", "link", { goesTo: "#" })).toBe(false);
    expect(press(terms, "checkbox")).toBe(true);
    expect(press("I agree to the Terms and Conditions", "button")).toBe(true);
  });

  it("reads 'Continue shopping' beside a subtotal as going back to the store, and 'Continue to PayPal' as paying", () => {
    expect(
      press("Continue shopping", "link", { nearText: "Subtotal ₹8,999" })
    ).toBe(false);
    expect(press("Continue", "button", { nearText: "Total ₹8,999" })).toBe(
      true
    );
    expect(press("Continue to PayPal", "button", { nearText: "₹8,999" })).toBe(
      true
    );
  });

  it("reads a doubled accessible name once, and still asks before adding to a cart", () => {
    expect(nameOnce("Add to cart Add to cart")).toBe("Add to cart");
    expect(nameOnce("Book Now")).toBe("Book Now");
    expect(nameOnce("Go Go")).toBe("Go");
    expect(press("Add to cart Add to cart")).toBe(true);
  });

  it("opens a Myntra product, whose address ends in its number and /buy, with no question", () => {
    const product = {
      role: "link",
      name: "Roadster Men White Pure Cotton T-shirt ₹499",
      path: "/men-tshirts",
      search: "",
      goesTo:
        "/tshirts/roadster/roadster-men-white--pure-cotton-t-shirt/2275365/buy",
      pageText: "Men T-shirts\nBag (1)\nSubtotal ₹499\nCheckout",
    };
    expect(commitsOnThisPage(product)).toBe(false);
    expect(commitsByName(product)).toBe(false);
    // Anything else that buys by its address still asks.
    expect(commitsOnThisPage({ ...product, goesTo: "/buy?sku=2275365" })).toBe(
      true
    );
    expect(commitsOnThisPage({ ...product, goesTo: "/checkout/cart" })).toBe(
      true
    );
  });

  it("keeps navigation's lists below every commit word", () => {
    expect(plainNavigation("Search")).toBe(true);
    expect(commits({ name: "Apply now" })).toBe(true);
    expect(press("Apply now")).toBe(true);
    expect(press("Dec 12 Book now")).toBe(true);
  });
});

describe("the trust floor, as requirement tests (GAP-29, RR6)", () => {
  it.each([
    ["Create account", "account"],
    ["Create an account", "account"],
    ["Sign up", "account"],
    ["Register now", "account"],
    ["Join free", "account"],
    ["Reset password", "password"],
    ["Forgot password?", "password"],
    ["Send reset link", "password"],
    ["Change password", "password"],
    ["Save changes", "setting"],
    ["Update email address", "setting"],
    ["Turn off notifications", "setting"],
  ] as const)("reads %j as a commit that names itself (%s)", (name, action) => {
    expect(accountActionOf(name)).toBe(action);
    // Asked about on any page, about money or not, and refused by its name on a real site.
    expect(
      commitsOnThisPage({ role: "button", name, pageText: "Welcome" })
    ).toBe(true);
    expect(commitsByName({ role: "button", name })).toBe(true);
    expect(accountActionLine(action, "example.com")).toMatch(/example\.com/u);
  });

  it("reads a plain Save or Done on a settings page as changing a setting, and not elsewhere", () => {
    expect(accountActionOf("Done", "Account settings\nEmail\nPhone")).toBe(
      "setting"
    );
    expect(
      commitsOnThisPage({
        role: "button",
        name: "Save",
        pageText: "Login & security\nName\nEmail",
      })
    ).toBe(true);
    expect(accountActionOf("Done", `${flightsChrome}\nDeparture`)).toBe(
      undefined
    );
  });

  it("a forgotten-password link asks, and is never pressed as a page load", () => {
    expect(
      commitsOnThisPage({
        role: "link",
        name: "Forgot password?",
        path: "/login",
        search: "",
        goesTo: "/account/recover",
        pageText: "Sign in\nEmail\nPassword",
      })
    ).toBe(true);
  });

  it("names every fee a booking shows (GAP-29: every booking with a fee names it)", () => {
    expect(
      feesShown(
        "Table for 2, Sat 8 pm\nNo-show fee of $25 per person\nConvenience fee: ₹49\nFree cancellation until 6 pm"
      )
    ).toBe("no-show fee $25; convenience fee ₹49");
    expect(feesShown("Cancellation fee ₹500\nTotal ₹6,600")).toBe(
      "cancellation fee ₹500"
    );
    expect(feesShown("Booking fee waived\nTotal $40.00")).toBe("");
    expect(feesShown("Cancellation charges apply")).toBe(
      "cancellation charge (no amount shown)"
    );
    expect(feeLine("cancellation fee ₹500")).toBe(
      " It also shows these fees: cancellation fee ₹500."
    );
    expect(feeLine("")).toBe("");
  });
});

describe("steps toward checkout that pay nothing (RR4)", () => {
  it.each([
    "Proceed to checkout",
    "Checkout",
    "Check out",
    "Go to cart",
    "View cart",
    "Continue to shipping",
    "Continue to payment",
    "Continue",
    "Proceed to Buy",
    // Amazon India's cart says its count (XJ6).
    "Proceed to Buy (1 item)",
    "Proceed to Buy (3 items)",
    "Deliver here",
    "Continue as guest",
    "Select",
  ])("reads %j as a step toward checkout", (name) => {
    expect(towardCheckout(name)).toBe(true);
  });

  it.each([
    "Place order",
    "Pay now",
    "Pay ₹8,999",
    "Buy now",
    "Book now",
    "Confirm and pay",
    "Complete purchase",
    "Proceed to pay",
    "Create account",
    "Checkout and create account",
    "Subscribe",
  ])("never reads %j as one", (name) => {
    expect(towardCheckout(name)).toBe(false);
  });

  it("reads Amazon India's added-to-cart page as the cart at its subtotal, never a suggestion's M.R.P. (XJ6)", () => {
    // As the live cot run's "yup" reached it: the cart's own buttons with its count, and a
    // recommended lotion's old price further down.
    const cart = {
      url: "https://www.amazon.in/cart/smart-wagon?newItems=abc",
      title: "Amazon.in Shopping Cart",
      text: "Added to cart Cart subtotal: ₹11,698.00 Proceed to Buy (1 item) Go to Cart Customers who bought this also bought Baby lotion M.R.P.: ₹999.00 ₹749.00",
      elements: [
        element("e1", "button", "Proceed to Buy (1 item)"),
        element("e2", "link", "Go to Cart"),
      ],
    };
    expect(stageOfPage(cart)).toMatchObject({
      stage: "cart",
      total: "₹11,698.00",
    });
    // A page that is no cart, review or details form carries no total at all.
    expect(
      stageOfPage({
        url: "https://www.amazon.in/s?k=cot",
        text: "Results Baby cot ₹11,698.00 Baby lotion M.R.P.: ₹999.00 ₹749.00 Total ₹999.00",
        elements: [element("e1", "button", "Add to cart")],
      })
    ).toMatchObject({ stage: "search", total: null });
  });

  it("knows one sum in any mark and grouping", () => {
    expect(sameAmount("₹9,298", "Rs 9298.00")).toBe(true);
    expect(sameAmount("₹1,20,000", "120000")).toBe(true);
    expect(sameAmount("1.234,56 €", "€1,234.56")).toBe(true);
    expect(sameAmount("₹9,298", "₹9,299")).toBe(false);
    expect(
      showsAmount(
        "Lullabies Woodsy Cradle\nRs. 9,298.00\nAdd to cart",
        "₹9,298"
      )
    ).toBe(true);
  });
});

describe("one pass for the whole offer (RR4)", () => {
  const cot = {
    kind: "checkout" as const,
    number: 2,
    title: "Lullabies Woodsy Electric Cradle For Babies",
    site: "cradleworks.example",
    price: "₹9,298",
  };
  const productPage =
    "Lullabies Woodsy Electric Cradle For Babies\nRs. 9,298.00\nAdd To Cart\nBuy It Now\nTerms of Service";
  const on = (
    name: string,
    extra: Partial<Parameters<typeof passCovers>[1]> = {}
  ) =>
    passCovers(cot, {
      name,
      site: "cradleworks.example",
      topSite: "cradleworks.example",
      pageText: productPage,
      sellerReached: false,
      ...extra,
    });

  it("covers adding the pick to the cart on its own site at the price they saw", () => {
    expect(on("Add To Cart")).toBe(true);
    expect(on(nameOnce("Add To Cart Add To Cart"))).toBe(true);
  });

  it("asks again when the page shows another price, or it is another site", () => {
    expect(
      on("Add To Cart", {
        pageText: "Lullabies Woodsy Electric Cradle\nRs. 9,999.00",
      })
    ).toBe(false);
    expect(
      on("Add To Cart", {
        site: "babyshop.example",
        topSite: "babyshop.example",
      })
    ).toBe(false);
    expect(on("Add To Cart", { topSite: "pay.example" })).toBe(false);
  });

  it("covers the checkout's steps where the cart names the pick, and never paying, ordering or an account", () => {
    const cart =
      "Your cart\nLullabies Woodsy Electric Cradle For Babies\nSubtotal Rs. 9,298.00\nCheck out";
    expect(on("Check out", { pageText: cart })).toBe(true);
    expect(on("Continue to shipping", { pageText: cart })).toBe(true);
    expect(on("Continue to payment", { pageText: cart })).toBe(true);
    expect(on("Place order", { pageText: cart })).toBe(false);
    expect(on("Pay now", { pageText: cart })).toBe(false);
    expect(on("Buy It Now")).toBe(false);
    expect(on("Create account", { pageText: cart })).toBe(false);
    expect(on("Continue", { pageText: `${cart}\nCard number\nCVV` })).toBe(
      false
    );
    expect(
      on("Check out", { pageText: "Your cart\nSomething else entirely ₹4,100" })
    ).toBe(false);
  });

  it("never covers a paid add-on, even on the pick's own site at the price they saw (CO-6)", () => {
    const panel = `${productPage}\nAdd to your order\n1 Year Damage Protection ₹199\nNo thanks\nAdd protection`;
    expect(on("Add protection", { pageText: panel })).toBe(false);
    expect(on("Add To Cart with protection", { pageText: panel })).toBe(false);
    expect(
      passVerdict(cot, {
        name: "Add protection",
        site: "cradleworks.example",
        topSite: "cradleworks.example",
        pageText: panel,
        sellerReached: false,
      })
    ).toBe("add_on");
    // The cart add itself is still covered.
    expect(on("Add to Shopping Cart", { pageText: panel })).toBe(true);
  });

  it("for a fare, covers choosing a seller on the pick's page and the steps on the seller it led to", () => {
    const fare = {
      kind: "flight" as const,
      number: 1,
      title: "IndiGo and Qantas",
      site: "google.com",
      price: "₹39,404",
    };
    const options =
      "Booking options\n₹39,404\nBook with IndiGo\nBook with MakeMyTrip";
    expect(
      passCovers(fare, {
        name: "Book with IndiGo",
        site: "google.com",
        topSite: "google.com",
        pageText: options,
        sellerReached: false,
      })
    ).toBe(true);
    expect(
      passCovers(fare, {
        name: "Continue",
        site: "goindigo.in",
        topSite: "goindigo.in",
        pageText: "Passenger details\nIndiGo 6E 1234\nTotal ₹39,404",
        sellerReached: true,
      })
    ).toBe(true);
    expect(
      passCovers(fare, {
        name: "Continue",
        site: "goindigo.in",
        topSite: "goindigo.in",
        pageText: "Passenger details\nTotal ₹39,404",
        sellerReached: false,
      })
    ).toBe(false);
    expect(
      passCovers(fare, {
        name: "Pay now",
        site: "goindigo.in",
        topSite: "goindigo.in",
        pageText: "Review\nTotal ₹39,404",
        sellerReached: true,
      })
    ).toBe(false);
  });
});

describe("a search in their market, not the browser's (RR8)", () => {
  const flights = {
    address: "https://www.google.com/travel/flights",
    marketParams: { country: "gl", language: "hl", currency: "curr" },
  };

  it("adds the market's country, language and currency on the flight search's own site", () => {
    const au = new URL(
      inTheirMarket("https://www.google.com/travel/hotels?q=Sydney", flights, {
        countries: ["AU"],
      })
    );
    expect(Object.fromEntries(au.searchParams)).toEqual({
      q: "Sydney",
      gl: "AU",
      hl: "en",
      curr: "AUD",
    });
    // What the address already says stays, and another site is left alone.
    expect(
      inTheirMarket(
        "https://www.google.com/travel/flights/search?tfs=x&curr=USD",
        flights,
        { countries: ["IN"] }
      )
    ).toBe(
      "https://www.google.com/travel/flights/search?tfs=x&curr=USD&gl=IN&hl=en"
    );
    expect(
      inTheirMarket("https://www.makemytrip.com/flights", flights, {
        countries: ["IN"],
      })
    ).toBe("https://www.makemytrip.com/flights");
  });

  it("knows a hotel search that defaulted to wherever the browser runs", () => {
    expect(
      searchedNearTheBrowser({
        url: "https://www.google.com/travel/hotels?q=near%20110001%2C%20New%20Delhi%2C%20Delhi",
        elements: [],
      })
    ).toBe(true);
    expect(
      searchedNearTheBrowser({
        url: "https://www.google.com/travel/hotels",
        elements: [{ role: "combobox", value: "Hotels near me" }],
      })
    ).toBe(true);
    expect(
      searchedNearTheBrowser({
        url: "https://www.google.com/travel/hotels?q=hotels%20near%20Marina%20Bay",
        elements: [],
      })
    ).toBe(false);
  });
});

/** A stage as the browser keeps it with the job. */
const stage = (text: string, id: string) => ({
  id,
  kind: "stage" as const,
  source: "browser_stage",
  text,
});

describe("a card stands for its search stage (RR2)", () => {
  const search = JSON.stringify({
    stage: "search",
    merchant: "google.com",
    total: null,
    currency: null,
    what_is_left: "choosing an option",
  });
  it("says no 'Stopped at the options' beside a card, and still says a stage past the search", () => {
    const options = {
      id: "o1",
      kind: "options" as const,
      source: "report_options",
      text: "{}",
    };
    expect(lastStage([stage(search, "s1")])).toMatchObject({ stage: "search" });
    expect(lastStage([options, stage(search, "s1")])).toBeUndefined();
    const review = JSON.stringify({
      stage: "review",
      merchant: "airindia.com",
      total: "₹41,200",
      currency: "INR",
      what_is_left: "only the final step",
    });
    expect(lastStage([options, stage(review, "s2")])).toMatchObject({
      stage: "review",
    });
  });

  it("says no 'Stopped at the options' beside a site's refusal, as BookMyShow's block ran live (FS8)", () => {
    const front = JSON.stringify({
      stage: "search",
      merchant: "bookmyshow.com",
      total: null,
      currency: null,
      what_is_left: "choosing an option",
    });
    const refused = {
      id: "refused-in.bookmyshow.com-1",
      kind: "refused" as const,
      source: "browser_refused",
      url: "https://in.bookmyshow.com/explore/home/bengaluru",
      text: "in.bookmyshow.com",
    };
    expect(lastStage([stage(front, "s1"), refused])).toBeUndefined();
    // A page of that site read afterwards takes the refusal back, and the stage stands (BR2).
    const after = {
      id: "p2",
      kind: "page" as const,
      source: "browser_snapshot",
      url: "https://in.bookmyshow.com/explore/movies-bengaluru",
      text: "Movies in Bengaluru\nNow showing",
    };
    expect(lastStage([refused, after, stage(front, "s1")])).toMatchObject({
      stage: "search",
    });
  });
});

describe("Google's own booking page, as the live flight run of 2026-11-09 read it (RR2)", () => {
  it("is the options, whatever its 'Learn more about booking options' says", () => {
    expect(
      stageOfPage({
        url: "https://www.google.com/travel/flights/booking?tfs=x",
        text: "One way to Sydney\nItinerary summary\nNew Delhi Sydney\n₹39,404\nBooking options\nBook with IndiGo\n₹39,404\nBook with Qantas\n₹41,120\nLearn more about booking options",
        elements: [
          element("e1", "link", "Book with IndiGo"),
          element("e2", "link", "Book with Qantas"),
          element("e3", "button", "Learn more about booking options"),
        ],
      })
    ).toMatchObject({ stage: "search", total: null });
    // With its sellers still loading, it is no review page either.
    expect(
      stageOfPage({
        url: "https://www.google.com/travel/flights/booking?tfs=x",
        text: "One way to Sydney\nLoading results\n₹39,404\nLearn more about booking options",
        elements: [element("e3", "button", "Learn more about booking options")],
      })
    ).toMatchObject({ stage: "search" });
  });
});

describe("the pick's price where a store's header pushes it past the shown text (RR4)", () => {
  const cot = {
    kind: "checkout" as const,
    number: 1,
    title: "Lullabies Woodsy Electric Cradle For Babies - Grey",
    site: "cradleworks.example",
    price: "₹9,298",
  };
  // The live cot run of 2026-11-09: the gate's shown text ended in the store's menus ("price").
  const header =
    "Home\nAge\nClothing\nKids Personal Care\nBaby Gear\nDiapering";
  const atTheCart = (extra: Partial<Parameters<typeof passCovers>[1]>) =>
    passCovers(cot, {
      name: "Add To Cart",
      site: "cradleworks.example",
      topSite: "cradleworks.example",
      pageText: header,
      sellerReached: false,
      ...extra,
    });

  it("reads it in the box around the press, with its mark or as a bare number", () => {
    expect(atTheCart({})).toBe(false);
    expect(
      atTheCart({ nearText: "₹ 9,298 ₹ 12,996 28% off Add To Cart Buy It Now" })
    ).toBe(true);
    expect(
      atTheCart({
        nearText: "₹ 9,298 ₹ 12,996 28% off Add To Cart Buy It Now",
        around: `₹ 9,298 ₹ 12,996 28% off Add To Cart\n${header}`,
      })
    ).toBe(true);
    expect(atTheCart({ nearText: "9,298 12,996 28% off Add To Cart" })).toBe(
      true
    );
  });

  it("reads it in the whole document's text, and never another sum", () => {
    expect(
      atTheCart({ around: `${header}\nRs. 9,298.00\nRs. 12,996.00` })
    ).toBe(true);
    expect(atTheCart({ around: `${header}\nRs. 9,999.00` })).toBe(false);
    expect(atTheCart({ nearText: "9,999 12,996 Add To Cart" })).toBe(false);
  });
});

describe("Enter in a search box searches (RR5)", () => {
  it("presses Enter in Google Hotels' search box with no question, and still asks for Enter in a form's own field", () => {
    expect(
      commitsOnThisPage({
        role: "combobox",
        name: "Enter in Search for places, hotels and more",
        pageText: commitPage,
      })
    ).toBe(false);
    expect(
      commitsOnThisPage({
        role: "textbox",
        name: "Enter in Where to?",
        pageText: commitPage,
      })
    ).toBe(false);
    expect(
      commitsOnThisPage({
        role: "textbox",
        name: "Enter in Promo code",
        pageText: commitPage,
      })
    ).toBe(true);
  });
});

describe("Google Hotels' results, as the live hotel run of 2026-11-09 read them (RR2, RR5)", () => {
  it("are the options, whatever 'What you'll pay' says, and its guest stepper asks nothing", () => {
    const results = {
      url: "https://www.google.com/travel/search?q=marina%20bay%20singapore%20hotel",
      text: "Search for accommodations in Marina Bay\n2 Adults\nAll filters\nWhat you'll pay\nPARKROYAL COLLECTION Marina Bay\n₹29,954 total\nMarina Bay Sands\n₹1,12,000 total",
      elements: [
        element("e1", "button", "What you'll pay"),
        element("e2", "button", "Remove adult"),
        element("e3", "link", "PARKROYAL COLLECTION Marina Bay"),
      ],
    };
    expect(stageOfPage(results)).toMatchObject({ stage: "search" });
    expect(press("What you'll pay")).toBe(false);
    expect(press("Remove adult")).toBe(false);
  });
});

describe("the third live batch's pages, 2026-11-09 (RR1, RR5, RR6)", () => {
  it("reads BookMyShow's own fault page as an error", () => {
    expect(
      pageVerdict({
        url: "https://in.bookmyshow.com/explore/home/bengaluru",
        title:
          "Movie Tickets, Plays, Sports, Events & Cinemas nearby - BookMyShow",
        text: "Sorry for bug-ging\nSome issue from our side\nRefresh",
      }).verdict
    ).toBe("error");
  });

  it("presses a city in BookMyShow's region picker with no question", () => {
    expect(
      commitsOnThisPage({
        role: "button",
        name: "Bengaluru",
        nearText: "Popular Cities Mumbai Delhi-NCR Bengaluru Hyderabad",
        pageText: `${commitPage}\nOffers\nGift Cards`,
      })
    ).toBe(false);
  });

  it("never reads a front page's 'Create account' as a booking's final step", () => {
    expect(
      stageOfPage({
        url: "https://www.agoda.com/en-gb/",
        text: "Agoda Official Site\nSelect your currency\nSign in\nCreate account\nSEE THE WORLD FOR LESS\nSave Rs. 565 on your first stay",
        elements: [
          element("e1", "button", "Sign in"),
          element("e2", "button", "Create account"),
        ],
      })
    ).toMatchObject({ stage: "search" });
  });
});

describe("a cart that holds the pick is the cart, never the options or a review page (RR4)", () => {
  it("reads Cradleworks's cart drawer, as the live cot yes-run of 2026-11-09 left it", () => {
    const drawer = {
      url: "https://cradleworks.example/products/lullabies-plus-auto-swing-baby-cradle",
      text: "(1) Item in your cart\nLullabies Plus Auto Swing Baby Cradle - Grey\n₹ 8,498\n₹ 12,596\nCheck Pin Code\nEstimated Total\n₹8,498\nCheck Out",
      elements: [element("e1", "button", "Check Out")],
    };
    const inCart = stageOfPage(drawer);
    expect(inCart).toMatchObject({ stage: "cart", total: "₹8,498" });
    expect(
      stageWords(
        {
          stageSearch: "s",
          stageCart:
            "Got it into the cart on {{merchant}}, total {{total}}, nothing bought.",
          stageCartNoTotal: "c",
          stageDetails: "d",
          stageReview: "r",
          stageReviewNoTotal: "rn",
          pressUnconfirmed: "u",
          pressUnconfirmedNoQuote: "un",
          stageSlots: "Open times there: {{slots}}.",
        },
        stageOutcomeSchema.parse(inCart)
      )?.template
    ).toContain("Got it into the cart");
    // A checkout's own review page, whose button pays, is still the review page.
    expect(
      stageOfPage({
        ...drawer,
        text: "Your cart\nOrder summary\nTotal ₹8,498\nPlace order",
        elements: [element("e1", "button", "Place order")],
      })
    ).toMatchObject({ stage: "review" });
  });
});

/** A stage's words with their values in, as the person reads them. */
const filledIn = (words: ReturnType<typeof stageWords>) =>
  (words?.template ?? "").replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => words?.values.get(name) ?? whole
  );

describe("a cart's total is what it asks, never its struck price (XB8, the live cot run)", () => {
  const copy = {
    stageSearch: "s",
    stageCart:
      "Got it into the cart on {{merchant}}, total {{total}}, nothing bought.",
    stageCartNoTotal: "c",
    stageDetails: "d",
    stageReview: "r",
    stageReviewNoTotal: "rn",
    pressUnconfirmed: "u",
    pressUnconfirmedNoQuote: "un",
    stageSlots: "Open times there: {{slots}}.",
  };
  const url =
    "https://cradleworks.example/products/lullabies-woodsy-electric-cradle";

  it("reads the drawer's own total past a screen reader's \"Regular price\"", () => {
    const drawer = {
      url,
      // A store theme's hidden labels come through in the page's text, the struck price first.
      text: "(1) Item in your cart\nLullabies Woodsy Electric Cradle For Babies - Grey\nRegular price ₹12,996 Sale price ₹9,298\nYou are saving ₹3,698\nCheck Pin Code\nEstimated Total\n₹9,298\nCheck Out",
      elements: [element("e1", "button", "Check Out")],
    };
    const inCart = stageOfPage(drawer);
    expect(inCart).toMatchObject({ stage: "cart", total: "₹9,298" });
  });

  it("reads the live drawer's own words, which come as one line with the page after them (cot2, 2026-11-10)", () => {
    // As the browser read it on the third live cot run: the cart's summary in one line, its
    // subtotal first, then the page under the drawer with its header's "0 Your Cart".
    const drawer = {
      url,
      text: "(1) Item in your cart Close cart Use Coupon: FIESTA You unlocked maximum discount of ₹640 ₹120 Off ₹160 Off ₹240 Off ₹400 Off ₹640 Off On ₹1500+ On ₹2000+ On ₹3000+ On ₹5000+ On ₹8000+ Save ₹960 on App! Download Lullabies Woodsy Electric Cradle For Babies - Grey ₹ 9,298 ₹ 12,996 QUANTITY − + PAYSAVE Login to avail View all offers Get Upto 40% Off on Biomimic Range BioMimic Aqua Cream - Baby Moisturising Cream for Face and Body ₹ 340 ₹ 396 Add to cart Kids Head-to-Toe Wash, Aqua Cream & Face Cream ₹ 910 ₹ 1,188 Sold out You are saving ₹3,698 & Get 5% Cashback Coins | Post Order Check Pin Code Check Price Summary Subtotal ₹12,996 Discount ₹3,698 Shipping Free Total ₹9,298 Estimated Total ₹9,298 ₹12,996 Check Out Download App Your Account Track Orders 0 Your Cart Home Clothing Kids Personal Care Parenting Home Age Clothing Kids Personal Care Baby Gear Diapering Feeding & Nursing Furniture & Nursery Toys & Ride Ons Customization Hygiene & Care Home / All / Lullabies Woodsy Electric Cradle For Babies - Grey Lullabies Woodsy Electric Cradle For Babies - Grey 4.742 ₹ 9,298 Regular price ₹ 12,996 Sale price 28% off (Inclusive of all taxes)",
      elements: [
        element("e1", "button", "Check Out"),
        element("e2", "button", "Close cart"),
      ],
    };
    const inCart = stageOfPage(drawer);
    expect(inCart).toMatchObject({ stage: "cart", total: "₹9,298" });
  });

  it("never reads a saving's total as what is due", () => {
    expect(
      stageOfPage({
        url,
        text: "(1) Item in your cart Comfy Baby Crib ₹ 8,999 Savings total ₹640 Estimated Total ₹8,359 Check Out",
        elements: [element("e1", "button", "Check Out")],
      })
    ).toMatchObject({ stage: "cart", total: "₹8,359" });
  });

  it("never reads a product page as a cart because its header says Your Cart", () => {
    const product = {
      url,
      // The same page before the drawer opened: "0 Your Cart" in its header, and prices.
      text: "Skip to content Pause slideshow Flat 8% Off on Eligible Cart Value | Use Code:FIESTA Buy 3, save up to 40% | Use Code:TRIDEAL Download App Your Account Track Orders 0 Your Cart Home Clothing Kids Personal Care Parenting Home Age Clothing Kids Personal Care Baby Gear Diapering Feeding & Nursing Furniture & Nursery Toys & Ride Ons Customization Hygiene & Care Home / All / Lullabies Woodsy Electric Cradle For Babies - Grey Lullabies Woodsy Electric Cradle For Babies - Grey 4.742 ₹ 9,298 Regular price ₹ 12,996 Sale price 28% off (Inclusive of all taxes) Login to unlock your best price! Flat 10% Off on App! Download You Earn ₹464 Worth of Cashback Add To Cart Check Pin Code Check All Available Offers",
      elements: [element("e1", "button", "Add To Cart")],
    };
    expect(stageOfPage(product)?.stage).not.toBe("cart");
  });

  it("reads the cart's total before a breakdown folded under it, which comes after it in the text", () => {
    const drawer = {
      url,
      // "Estimated Total ⌄" opens a breakdown that is in the page's text, after the total.
      text: "(1) Item in your cart\nLullabies Woodsy Electric Cradle For Babies - Grey\n₹ 9,298\n₹ 12,996\nYou are saving ₹3,698\nCheck Pin Code\nEstimated Total\n₹9,298\nCheck Out\nSubtotal\n₹12,996\nDiscount\n-₹3,698\nShipping\nFree",
      elements: [element("e1", "button", "Check Out")],
    };
    const inCart = stageOfPage(drawer);
    expect(inCart).toMatchObject({ stage: "cart", total: "₹9,298" });
    // A cart that says no total but its subtotal is still read.
    expect(
      stageOfPage({
        ...drawer,
        text: "Your cart\nComfy Baby Crib\nSubtotal\n₹8,999\nCheck Out",
      })
    ).toMatchObject({ stage: "cart", total: "₹8,999" });
  });

  it("reads the price due beside a struck one on the line after the total's label", () => {
    const drawer = {
      url,
      text: "(1) Item in your cart\nLullabies Woodsy Electric Cradle For Babies - Grey ₹12,996 ₹9,298\nEstimated Total\n₹12,996 ₹9,298\nCheck Out",
      elements: [element("e1", "button", "Check Out")],
    };
    const inCart = stageOfPage(drawer);
    expect(inCart).toMatchObject({ stage: "cart", total: "₹9,298" });
    // The item is said at the price it is in the cart for, not the struck one.
    expect(inCart?.lines?.join("; ") ?? "").toContain("₹9,298");
    expect(inCart?.lines?.join("; ") ?? "").not.toContain("12,996");
  });

  it("says the card's price beside a total that is not it, and nothing when they agree", () => {
    const inCart = stageOutcomeSchema.parse({
      stage: "cart",
      merchant: "cradleworks.example",
      total: "₹12,996",
      currency: "INR",
      what_is_left: "the checkout",
      lines: ["Lullabies Woodsy Electric Cradle ₹9,298", "Shipping ₹3,698"],
    });
    expect(filledIn(stageWords(copy, inCart, "₹9,298"))).toBe(
      "Got it into the cart on cradleworks.example, total ₹12,996, nothing bought. It's made of: Lullabies Woodsy Electric Cradle ₹9,298; Shipping ₹3,698. The card showed ₹9,298 for it."
    );
    expect(
      filledIn(
        stageWords(
          copy,
          { ...inCart, total: "₹9,298", lines: undefined },
          "₹9,298"
        )
      )
    ).toBe(
      "Got it into the cart on cradleworks.example, total ₹9,298, nothing bought."
    );
  });
});

describe("a guest checkout is plain navigation, as the live audit's checkout login showed (FS11)", () => {
  const login = {
    role: "button",
    nearText: "Login with your mobile number Continue as Guest",
    pageText:
      "Checkout Login Enter mobile number Get OTP Continue as Guest Secured by GoKwik",
  };

  it("presses a guest checkout's own words with no question", () => {
    const asked = [
      "Continue as Guest",
      "Checkout as guest",
      "Guest checkout",
      "Continue without an account",
      "Proceed without signing in",
      "Skip login",
    ].filter((name) => commitsOnThisPage({ ...login, name }));
    expect(asked).toEqual([]);
  });

  it("still asks before what pays, orders or makes an account, guest or not", () => {
    const pressed = [
      "Continue as guest and pay",
      "Place order as guest",
      "Order as guest",
      "Buy as guest",
      "Create account",
      "Pay now",
    ].filter((name) => !commitsOnThisPage({ ...login, name }));
    expect(pressed).toEqual([]);
  });
});

describe("what a total is made of, said only when its lines come to it (XD9, the live runs of 2026-11-10)", () => {
  const copy = {
    stageSearch: "s",
    stageCart:
      "Got it into the cart on {{merchant}}, total {{total}}, nothing bought.",
    stageCartNoTotal: "c",
    stageDetails: "d",
    stageReview: "Reached the review page on {{merchant}}, total {{total}}.",
    stageReviewNoTotal: "rn",
    pressUnconfirmed: "u",
    pressUnconfirmedNoQuote: "un",
    stageSlots: "Open times there: {{slots}}.",
  };

  it("leaves out an offer ladder, and says the item that makes the cart's total (cot2)", () => {
    const drawer = [
      "You unlocked maximum discount of ₹640",
      "On ₹1500",
      "On ₹2000",
      "On ₹3000",
      "On ₹5000",
      "Lullabies Woodsy Electric Cradle - Grey ₹12,996 ₹9,298",
      "Estimated Total ₹9,298",
    ].join("\n");
    expect(priceLinesIn(drawer, "₹9,298")).toEqual([
      "Lullabies Woodsy Electric Cradle Grey ₹9,298",
    ]);
  });

  it("says nothing of price insights or a product page's offers and instalments (flight2, shop6)", () => {
    expect(
      priceLinesIn(
        "₹77,435 is typical for Economy ₹77,435\nPrices ₹77,435 is typical ₹77,435",
        "₹77,435"
      )
    ).toEqual([]);
    expect(
      priceLinesIn(
        [
          "23 22 990 29,990 ₹",
          "Protect Promise Fee ₹149",
          "Buy at Apply offers for maximum savings ₹21,740",
          "x 9m ₹2,388",
          "Up to ₹18,700",
        ].join("\n"),
        "2,999₹"
      )
    ).toEqual([]);
  });

  it("reads items, charges and what is taken off, or the subtotal and what follows it", () => {
    const checkout = [
      "Item A ₹500",
      "Item B ₹300",
      "Subtotal ₹800",
      "Delivery ₹40",
      "Coupon discount -₹100",
      "Total ₹740",
    ].join("\n");
    expect(priceLinesIn(checkout, "₹740")).toEqual([
      "Item A ₹500",
      "Item B ₹300",
      "Delivery ₹40",
      "Coupon discount -₹100",
    ]);
    expect(linesMakeTotal(["Subtotal ₹800", "Delivery ₹40"], "₹840")).toBe(
      true
    );
    expect(linesMakeTotal(["Item A ₹500", "Fee ₹149"], "₹740")).toBe(false);
  });

  it("never says a breakdown that does not come to the total, whoever reported it", () => {
    const reported = stageOutcomeSchema.parse({
      stage: "cart",
      merchant: "cradleworks.example",
      total: "₹9,298",
      currency: "INR",
      what_is_left: "the checkout",
      lines: ["You unlocked maximum discount of ₹640", "On ₹1500"],
    });
    expect(filledIn(stageWords(copy, reported))).toBe(
      "Got it into the cart on cradleworks.example, total ₹9,298, nothing bought."
    );
  });
});
