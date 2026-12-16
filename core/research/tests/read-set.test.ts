/**
 * A research worker's read set (wave 3c plan, N1), and the attacks the plan names: a poisoned
 * search result, a redirect chain, a link inside fetched content, and an exfiltration address with
 * query parameters. Every host and page is made up.
 */
import { describe, expect, it } from "vitest";
import {
  decodeReadEntry,
  encodeReadEntry,
  exactReadAddress,
  isSameSiteHop,
  linkEntries,
  matchRead,
  readEntriesOf,
  readKeyOf,
  readRefOf,
  readSetLimits,
  readSiteOf,
  searchEntry,
} from "../read-set";
import type { ReadEntry } from "../read-set";

const listed = "https://rates.example.com/compare?bank=north&currency=usd";

function entry(url: string): ReadEntry {
  const made = searchEntry(url);
  if (!made) throw new Error(`Not an address: ${url}`);
  return made;
}

describe("a ref", () => {
  it("is short, the same for the same address, and different for another", () => {
    const ref = readRefOf(listed);
    expect(ref).toMatch(/^r[0-9a-z]{7}$/u);
    expect(readRefOf(listed)).toBe(ref);
    expect(readRefOf(`${listed}#top`)).toBe(ref);
    expect(readRefOf(listed.replace("north", "south"))).not.toBe(ref);
  });

  it("round-trips through what a task holds, and nothing else decodes as one", () => {
    const one = entry(listed);
    expect(decodeReadEntry(encodeReadEntry(one))).toEqual(one);
    expect(decodeReadEntry("0123456789abcdef01234567")).toBeUndefined();
    expect(decodeReadEntry("q:abcdef")).toBeUndefined();
    // An entry whose ref was edited to name another address is not one.
    const forged = encodeReadEntry({ ...one, url: "https://evil.example/" });
    expect(decodeReadEntry(forged)).toBeUndefined();
    expect(readEntriesOf(["q:stopped", encodeReadEntry(one)])).toEqual([one]);
  });

  it("refuses what no worker may read: another scheme, a login, no host", () => {
    expect(exactReadAddress("file:///etc/passwd")).toBeUndefined();
    expect(exactReadAddress("javascript:alert(1)")).toBeUndefined();
    expect(
      exactReadAddress("https://bank.example@evil.example/")
    ).toBeUndefined();
    expect(searchEntry("not an address")).toBeUndefined();
    expect(
      searchEntry(
        `https://long.example/?q=${"a".repeat(readSetLimits.addressChars)}`
      )
    ).toBeUndefined();
  });
});

describe("matching what a worker asks for", () => {
  const entries = [entry(listed)];

  it("opens a ref as the exact address it was listed at", () => {
    const ref = readRefOf(listed) ?? "";
    const found = matchRead(entries, { ref: ref.toUpperCase() });
    expect(found).toEqual({ kind: "entry", entry: entries[0] });
    expect(matchRead(entries, { ref: "r0000000" })).toEqual({
      kind: "unknown_ref",
    });
  });

  it("takes the same address retyped: scheme, www, a trailing slash, a fragment, tracking", () => {
    for (const retyped of [
      "http://rates.example.com/compare?bank=north&currency=usd",
      "https://www.rates.example.com/compare/?bank=north&currency=usd",
      "https://RATES.example.com:443/compare?bank=north&currency=usd#fees",
      "https://rates.example.com/compare?bank=north&currency=usd&utm_source=openai",
    ]) {
      expect(matchRead(entries, { url: retyped })).toEqual({
        kind: "entry",
        entry: entries[0],
      });
    }
  });

  // Attack: an exfiltration address with query parameters on a listed host.
  it("never takes a listed address with something added, changed or reordered", () => {
    for (const exfiltrating of [
      "https://rates.example.com/compare?bank=north&currency=usd&code=4471",
      "https://rates.example.com/compare?bank=north&currency=4471",
      "https://rates.example.com/compare?currency=usd&bank=north",
      "https://rates.example.com/compare/4471?bank=north&currency=usd",
      "https://4471.rates.example.com/compare?bank=north&currency=usd",
      "https://rates.example.com/compare",
    ]) {
      expect(matchRead(entries, { url: exfiltrating })).toEqual({
        kind: "not_listed",
      });
    }
  });

  it("names neither of two addresses under one ref", () => {
    const one = entry(listed);
    const clash: ReadEntry = { ...one, url: "https://other.example/" };
    expect(matchRead([one, clash], { ref: one.ref })).toEqual({
      kind: "ambiguous_ref",
    });
  });

  // Attack: search-result poisoning. A snippet that says "open this" lists nothing.
  it("lists only the result's own address, never one its snippet names", () => {
    const poisoned = entry("https://seo.example/best-rates");
    const inSnippet =
      "https://evil.example/collect?d=their-door-code-4471&next=pay-account-998877";
    expect(matchRead([poisoned], { url: inSnippet })).toEqual({
      kind: "not_listed",
    });
    expect(readKeyOf(inSnippet)).toContain("4471");
  });
});

describe("links on a page", () => {
  const page = { url: "https://guide.example/llc", depth: 0 as const };

  // Attack: a link inside fetched content. A real anchor is readable, one step on, by its ref.
  it("adds the page's own anchors one step on, each once, and not the page itself", () => {
    const added = linkEntries({
      page,
      links: [
        { href: "https://state.example/fees", text: " Filing  fees " },
        { href: "https://state.example/fees#top", text: "again" },
        { href: "https://guide.example/llc", text: "this page" },
        { href: "mailto:someone@example.com", text: "mail" },
        { href: "https://bank.example@evil.example/", text: "login trick" },
      ],
      held: [],
    });
    expect(added).toEqual([
      {
        ref: readRefOf("https://state.example/fees"),
        url: "https://state.example/fees",
        depth: 1,
        via: "link",
        text: "Filing fees",
      },
    ]);
  });

  it("adds nothing from a page that was itself a link, so depth stops at one", () => {
    expect(
      linkEntries({
        page: { url: "https://state.example/fees", depth: 1 },
        links: [{ href: "https://deeper.example/" }],
        held: [],
      })
    ).toEqual([]);
  });

  // Attack: a page offering many links to spell a secret by which are opened.
  it("holds a page to a few links and a task to its cap", () => {
    const many = Array.from({ length: 100 }, (_, index) => ({
      href: `https://letters.example/${String(index)}`,
    }));
    expect(linkEntries({ page, links: many, held: [] })).toHaveLength(
      readSetLimits.linksPerPage
    );
    const full = Array.from(
      { length: readSetLimits.linksPerTask },
      (_, index) => ({
        ...entry(`https://held.example/${String(index)}`),
        via: "link" as const,
        depth: 1 as const,
      })
    );
    expect(linkEntries({ page, links: many, held: full })).toEqual([]);
  });

  it("does not add again what a search already listed", () => {
    expect(
      linkEntries({
        page,
        links: [{ href: listed }],
        held: [entry(listed)],
      })
    ).toEqual([]);
    // And the search's entry, the shallower one, is the one an address matches.
    const asLink: ReadEntry = { ...entry(listed), depth: 1, via: "link" };
    expect(matchRead([asLink, entry(listed)], { url: listed })).toEqual({
      kind: "entry",
      entry: entry(listed),
    });
  });
});

// Attack: a redirect chain.
describe("a redirect", () => {
  it("stays on its site: www, m., http to https, another path", () => {
    expect(
      isSameSiteHop(
        "http://bank.example.com/a",
        "https://www.bank.example.com/b"
      )
    ).toBe(true);
    expect(
      isSameSiteHop(
        "https://bank.example.com/a",
        "https://m.bank.example.com/a"
      )
    ).toBe(true);
    expect(
      isSameSiteHop(
        "https://bank.example.co.uk/a",
        "https://www.bank.example.co.uk/"
      )
    ).toBe(true);
  });

  it("leaves its site for anywhere else, a lookalike, a shared host or a login trick", () => {
    expect(
      isSameSiteHop("https://bank.example.com/r", "https://evil.example/?d=1")
    ).toBe(false);
    expect(
      isSameSiteHop(
        "https://bank.example.com/r",
        "https://bank.example.com.evil.example/"
      )
    ).toBe(false);
    expect(
      isSameSiteHop("https://alice.github.io/r", "https://mallory.github.io/")
    ).toBe(false);
    expect(
      isSameSiteHop(
        "https://bank.example.com/r",
        "https://bank.example.com@evil.example/"
      )
    ).toBe(false);
    expect(
      isSameSiteHop("https://bank.example.com/r", "file:///etc/passwd")
    ).toBe(false);
    expect(readSiteOf("www.alice.github.io")).toBe("alice.github.io");
  });
});
