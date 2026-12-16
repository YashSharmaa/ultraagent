/**
 * The stores a person named (decisions SXSY3-1, SXSY3-4, SXSY3-9), read by code from their own
 * words and the job's record, on acceptance run 12: "on Amazon India, Flipkart and Croma".
 * Its answer named two refusals and never Amazon. Only a shop is one (SXSY3-9): step y3's cold
 * check found run 12's own words naming sony.co.in, headphones.com, india.com and stock.com from
 * its search's listings, and scenario 06's naming granola.ai, slack.com and google.com.
 */
import { describe, expect, it } from "vitest";
import {
  hasShopName,
  namedStoresOf,
  namesStore,
  shopCountryOf,
  storeLabelOf,
} from "../named-stores";

/** Acceptance scenario 12's own words, as its ask was written. */
const run12 =
  "I want to buy the Sony WH-1000XM5 headphones in black. What's the price right now on Amazon India, Flipkart and Croma, which is cheapest, and is it in stock there? Links please.";
const flipkartPage =
  "https://www.flipkart.com/sony-wh-1000xm5-best-noise-cancelling-wireless-over-ear-headphones-8-mics-comfortable-bluetooth-wired/p/itm9ee097bc0ae76";
const cromaPage =
  "https://www.croma.com/sony-wh-1000xm5-bluetooth-headphone-with-mic-auto-noise-cancellation-optimizer-over-ear-black-/p/262565";
/**
 * What a search for run 12's words lists, as a search does: the maker's own page, a site named
 * for the product, a news page and a site named for a word of theirs, beside the three stores.
 */
const run12Listings = [
  "https://www.sony.co.in/electronics/headband-headphones/wh-1000xm5",
  "https://www.headphones.com/products/sony-wh-1000xm5",
  "https://www.amazon.in/Sony-WH-1000XM5-Cancelling-Headphones-Hands-Free/dp/B09XS7JWHH",
  "https://www.india.com/technology/sony-wh-1000xm5-price-in-india-6123456/",
  flipkartPage,
  cromaPage,
  "https://www.stock.com/sony-wh-1000xm5",
];
/** Scenario 06's own words: a research ask that names products and apps, and no store. */
const scenario06 =
  "I need a proper deep dive, not a quick answer: compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Cover current pricing per seat, what each does with our recordings and transcripts (retention, and whether they train on our data), and integrations with Google Calendar, Slack and HubSpot. Give me sources and a clear recommendation. Take the time you need and tell me when you're done.";

describe("the stores they named (SXSY3-4)", () => {
  it("names all three of run 12's stores, Amazon India by the known list, in the order they wrote them", () => {
    // What the job's record held in run 12: the two stores it was turned away from, and nothing
    // of Amazon's.
    expect(
      namedStoresOf({
        request: run12,
        country: "IN",
        went: [flipkartPage, cromaPage],
      })
    ).toEqual(["amazon.in", "flipkart.com", "croma.com"]);
  });

  it("takes a shop's own name from its site, whether the job got to it or not", () => {
    expect(storeLabelOf("https://www.reliancedigital.in/sony/p/1")).toBe(
      "reliancedigital"
    );
    expect(
      namesStore("is it cheaper at Reliance Digital?", "reliancedigital.in")
    ).toBe(true);
    expect(
      namesStore("check JB Hi-Fi and Harvey Norman", "jbhifi.com.au")
    ).toBe(true);
    // A site they did not name is not one of theirs, wherever the job read it; Flipkart, which
    // they named, is theirs whether the job got to it or not.
    expect(namesStore(run12, "reliancedigital.in")).toBe(false);
    expect(
      namedStoresOf({
        request: run12,
        country: "IN",
        went: ["https://www.reliancedigital.in/sony/p/1", cromaPage],
      })
    ).toEqual(["amazon.in", "flipkart.com", "croma.com"]);
  });

  it("names a shop whose name is an everyday word only where they wrote it as a name", () => {
    expect(
      namesStore(
        "I'm training for a decathlon, which running shoes should I buy?",
        "decathlon.in"
      )
    ).toBe(false);
    expect(
      namesStore("Is the Kiprun shoe cheaper at Decathlon?", "decathlon.in")
    ).toBe(true);
  });

  it("names a store that is an everyday word only where they wrote it as a name", () => {
    const went = ["https://www.target.com/p/sony-xm5"];
    expect(
      namedStoresOf({
        request: "my target is $300 for good headphones",
        country: "US",
        went,
      })
    ).toEqual([]);
    expect(
      namedStoresOf({
        request: "what does Target sell the XM5 for?",
        country: "US",
        went,
      })
    ).toEqual(["target.com"]);
  });

  it("says a store of the known list at its site for the country named beside it, else theirs", () => {
    expect(
      namedStoresOf({
        request: "Amazon Australia price?",
        country: "IN",
        went: [],
      })
    ).toEqual(["amazon.com.au"]);
    expect(
      namedStoresOf({
        request: "price on amazon please",
        country: "US",
        went: [],
      })
    ).toEqual(["amazon.com"]);
    // Where the record already holds one of its sites, that one, and no second.
    expect(
      namedStoresOf({
        request: "price on Amazon",
        country: "IN",
        went: ["https://www.amazon.com/dp/B09XS7JWHH"],
      })
    ).toEqual(["amazon.com"]);
    // A store the list has nowhere for them is left to what the job saw.
    expect(
      namedStoresOf({ request: "Flipkart?", country: "US", went: [] })
    ).toEqual([]);
  });
});

describe("only a shop is a store they named (SXSY3-9)", () => {
  it("names run 12's three stores and none of its search's other sites, whose names are words of theirs", () => {
    // Before: sony.co.in, headphones.com, amazon.in, india.com, flipkart.com, croma.com and
    // stock.com, so its answer said "I couldn't check sony.co.in, headphones.com, india.com and
    // stock.com this time."
    expect(
      namedStoresOf({
        request: run12,
        country: "IN",
        went: run12Listings,
        listed: run12Listings,
      })
    ).toEqual(["amazon.in", "flipkart.com", "croma.com"]);
    const others = ["sony.co.in", "headphones.com", "india.com", "stock.com"];
    expect(others.filter((site) => namesStore(run12, site))).toEqual([]);
    expect(namesStore(run12, "amazon.in")).toBe(true);
  });

  it("names nothing in a research ask whose products and apps are no stores (scenario 06)", () => {
    const sites = [
      "granola.ai",
      "otter.ai",
      "fireflies.ai",
      "google.com",
      "slack.com",
      "hubspot.com",
    ];
    // Before: every one, so each research worker that read one was told to give its price.
    expect(sites.filter((site) => namesStore(scenario06, site))).toEqual([]);
    expect(
      namedStoresOf({
        request: scenario06,
        country: "IN",
        went: sites.map((site) => `https://www.${site}/pricing`),
        listed: sites.map((site) => `https://www.${site}/`),
      })
    ).toEqual([]);
  });

  it("names no page they pasted or site they asked about that is no shop", () => {
    const pasted =
      "Can you summarise this for me? https://www.nytimes.com/2026/11/26/technology/ai-shopping-agents.html";
    expect(namesStore(pasted, "nytimes.com", ["www.nytimes.com"])).toBe(false);
    expect(
      namesStore(
        "What does Reddit say about the Sony WH-1000XM5?",
        "reddit.com"
      )
    ).toBe(false);
    // A shop's page they typed is one they named, though their words never spell its name.
    expect(
      namesStore("is this one cheaper anywhere?", "croma.com", [
        "www.croma.com",
      ])
    ).toBe(true);
    expect(namesStore("is this one cheaper anywhere?", "croma.com")).toBe(
      false
    );
  });

  it("says a shop at the site for the country named beside it, before a site the job went to", () => {
    // Before: amazon.com, the site the job went to, where they asked for Amazon India.
    expect(
      namedStoresOf({
        request: "What does it cost on Amazon India?",
        country: "IN",
        went: ["https://www.amazon.com/dp/B09XS7JWHH"],
      })
    ).toEqual(["amazon.in"]);
  });

  it("says a shop at a site its searches listed only where nothing else says which", () => {
    const listed = ["https://www.amazon.com/dp/B09XS7JWHH"];
    // Their own country's site, where the job never went to the one a search listed.
    expect(
      namedStoresOf({
        request: "price on Amazon",
        country: "IN",
        went: [],
        listed,
      })
    ).toEqual(["amazon.in"]);
    // Where their country says none, the listed one, so the shop is still said.
    expect(
      namedStoresOf({
        request: "price on Amazon",
        country: undefined,
        went: [],
        listed,
      })
    ).toEqual(["amazon.com"]);
  });

  it("knows a shop by its own name on any address, for the gate's own check, and nothing else", () => {
    expect(hasShopName("croma.com")).toBe(true);
    expect(hasShopName("www.flipkart.com")).toBe(true);
    expect(hasShopName("croma.example")).toBe(true);
    expect(hasShopName("nytimes.com")).toBe(false);
    expect(hasShopName("headphones.com")).toBe(false);
    expect(hasShopName("granola.ai")).toBe(false);
  });
});

describe("a shop's own country, for its way out (SXSY3-2)", () => {
  it("reads its address, then the known list, then theirs", () => {
    expect(shopCountryOf("https://www.amazon.in/dp/x", "US")).toBe("IN");
    expect(shopCountryOf("jbhifi.com.au", "IN")).toBe("AU");
    expect(shopCountryOf("https://www.argos.co.uk/product/1", "IN")).toBe("GB");
    expect(shopCountryOf(flipkartPage, "AU")).toBe("IN");
    expect(shopCountryOf(cromaPage, "in")).toBe("IN");
    // A shop the list knows on a ".com" address sells where the list has it (SXSY3-9).
    expect(shopCountryOf(cromaPage, "AU")).toBe("IN");
    expect(shopCountryOf("https://www.costco.com/sony.html", "IN")).toBe("US");
    // An ending anyone can buy says nothing of a country.
    expect(shopCountryOf("https://shop.example.io/p/1", "AU")).toBe("AU");
    expect(shopCountryOf("https://shop.example.com/p/1", undefined)).toBe(
      undefined
    );
  });
});
