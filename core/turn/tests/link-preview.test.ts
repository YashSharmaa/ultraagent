import { describe, expect, it } from "vitest";
import { ownLinkPreview, previewAddress } from "../link-preview";

const source = "https://www.weather.com.au/nsw/sydney/sydney";
const listed = (address: string) => address === source;

describe("which link shows its preview (decision WV5)", () => {
  it("previews the one source a search listed, as a weather card does", () => {
    expect(
      previewAddress({
        bubbles: ["It's 15.9°C in Sydney, feels like 10°C.", source],
        written: `It's 15.9°C in Sydney, feels like 10°C.\n${source}`,
        listed,
      })
    ).toBe(source);
  });

  it("previews an address the style guard took tracking off, never one with more on it", () => {
    const tracked = `${source}?utm_source=openai`;
    const tracking = (address: string) => address === tracked;
    expect(
      previewAddress({
        bubbles: [`See ${source}`],
        written: `See ${tracked}`,
        listed: tracking,
      })
    ).toBe(source);
    expect(
      previewAddress({
        bubbles: [`See ${source}?q=their-door-code`],
        written: `See ${source}?q=their-door-code`,
        listed,
      })
    ).toBeUndefined();
  });

  it("previews nothing a search did not list, even on the same site", () => {
    expect(
      previewAddress({
        bubbles: ["https://www.weather.com.au/nsw/sydney/other"],
        written: "https://www.weather.com.au/nsw/sydney/other",
        listed,
      })
    ).toBeUndefined();
  });

  it("previews nothing in a reply with no link", () => {
    expect(
      previewAddress({ bubbles: ["Sunny."], written: "Sunny.", listed })
    ).toBeUndefined();
  });

  it("previews one link of several, the first listed one in the reply's first part (CBK12)", () => {
    const bom = "https://www.bom.gov.au/nsw/forecasts/sydney.shtml";
    const two = `${source}\n${bom}`;
    expect(
      previewAddress({ bubbles: [two], written: two, listed: () => true })
    ).toBe(source);
    // The first is a model's own: the next listed one in that part is the one.
    const composed = `https://www.weather.com.au/nsw/sydney/sydney?ref=them\n${bom}`;
    expect(
      previewAddress({
        bubbles: [composed],
        written: composed,
        listed: (address) => address === bom,
      })
    ).toBe(bom);
    // A first part whose links are all a model's has none, whatever a later part lists.
    expect(
      previewAddress({
        bubbles: ["https://made.example/up", bom],
        written: `https://made.example/up\n${bom}`,
        listed: (address) => address === bom,
      })
    ).toBeUndefined();
  });

  it("previews the pick's own link among three listed links, and only one", () => {
    const links = [
      "https://bluegrid.example/day-pass",
      "https://kilnhouse.example/passes",
      "https://harbourloft.example/day",
    ];
    const words = `Also ${links[0] ?? ""} and ${links[2] ?? ""}\nKiln House Desks is the pick: ${links[1] ?? ""}`;
    expect(
      previewAddress({
        bubbles: [words],
        written: words,
        listed: (address) => links.includes(address),
        main: links[1],
      })
    ).toBe(links[1]);
    // A main link nothing listed is never previewed: the first listed one is.
    expect(
      previewAddress({
        bubbles: [words],
        written: words,
        listed: (address) => address !== links[1],
        main: links[1],
      })
    ).toBe(links[0]);
  });

  it("never previews an address a model composed, even named as the main one", () => {
    const made = "https://bluegrid.example/day-pass?name=their-door-code";
    expect(
      previewAddress({
        bubbles: [`See ${made}`],
        written: `See ${made}`,
        listed: (address) => address === "https://bluegrid.example/day-pass",
        main: made,
      })
    ).toBeUndefined();
  });

  it("reads past the full stop that ends a sentence", () => {
    expect(
      previewAddress({
        bubbles: [`Source: ${source}.`],
        written: `Source: ${source}.`,
        listed,
      })
    ).toBe(source);
  });
});

describe("our own link's preview (decision PR6, amending WV5)", () => {
  const origin = "https://t.example.com";
  const page = `${origin}/files/${"a".repeat(43)}`;
  const share = `${origin}/files/${"b".repeat(44)}`;

  it("lets a page of ours, or its share copy, show its card", () => {
    expect(ownLinkPreview(page, origin)).toBe(page);
    expect(ownLinkPreview(share, origin)).toBe(share);
  });

  it("refuses anything else, and everything where there is no public address", () => {
    expect(ownLinkPreview(page, undefined)).toBeUndefined();
    expect(ownLinkPreview(`${page}?x=1`, origin)).toBeUndefined();
    expect(ownLinkPreview(`${page}#share`, origin)).toBeUndefined();
    expect(ownLinkPreview(`${page}/card.png`, origin)).toBeUndefined();
    expect(
      ownLinkPreview(page.replace("https://", "http://"), origin)
    ).toBeUndefined();
    expect(
      ownLinkPreview(`https://evil.example/files/${"a".repeat(43)}`, origin)
    ).toBeUndefined();
    expect(
      ownLinkPreview(
        `https://u:p@t.example.com/files/${"a".repeat(43)}`,
        origin
      )
    ).toBeUndefined();
    expect(ownLinkPreview("not a link", origin)).toBeUndefined();
  });
});
