/**
 * No company behind us is named to a person (the founders, 2026-11-21; decision LPW1). The names
 * come from the adapters' own declarations, the same source a deletion's receipt was built from,
 * so a vendor added tomorrow is covered here without a list. Two kinds of name are a person's own
 * and may be said back to them: the chat app they write on, and a service they connect. The trust
 * page's vendor table is not walked here: it is drawn from the declarations by `publicStatement`
 * under the control `trust.vendor_countries`, and naming them there is what that control is for.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import plane from "@config/control-plane";
import { accountCopy, placesCopy, siteCopy } from "@config/copy";
import {
  privacyPolicy,
  publicPages,
  termsPolicy,
  textsOf,
} from "@config/public-pages";
import { adapterRegistry } from "@compose/registry";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { channelIdSchema, vendorIsChosen } from "@core/control-plane/types";
import { channelNameOf } from "@core/rights/copy";
import { receiptLines, receiptSummary } from "@core/rights/receipt";
import type { ErasureReceipt } from "@core/rights/receipt";

const vendors = [
  ...new Set(
    [...buildAdapterCatalog(adapterRegistry).values()].flatMap(({ handling }) =>
      handling?.vendor.kind === "third-party" && vendorIsChosen(handling.vendor)
        ? [handling.vendor.name]
        : []
    )
  ),
];

/** A person's own: the chat apps they write on and the services they can connect. */
const theirs = new Set([
  ...channelIdSchema.options.map((channel) => channelNameOf(channel)),
  ...Object.values(plane.copy.connect.providers),
]);

function escaped(name: string) {
  return name.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/** Each vendor's name found in a line, as a word, case and all. */
function namedIn(line: string, allowed: ReadonlySet<string>) {
  return vendors.filter(
    (name) =>
      !allowed.has(name) &&
      new RegExp(`(?<![\\w.-])${escaped(name)}(?![\\w])`, "u").test(line)
  );
}

/** Every string a config value's JSON holds, keys included (as `copy-words.test.ts` reads it). */
function stringsOf(json: string, path: string): [string, string][] {
  const literal = /"((?:[^"\\]|\\.)*)"/gu;
  return [...json.matchAll(literal)].map((match) => [
    path,
    z.string().parse(JSON.parse(`"${match[1] ?? ""}"`)),
  ]);
}

function vendorsSaid(lines: readonly [string, string][]) {
  return lines.flatMap(([path, line]) =>
    namedIn(line, theirs).map((name) => `${path}: ${name}`)
  );
}

describe("the vendors' own declarations", () => {
  it("give the names this walks, so a new vendor is covered with no list here", () => {
    expect(vendors.length).toBeGreaterThan(20);
    expect(theirs.size).toBeGreaterThan(3);
  });
});

describe("every line a person reads (LPW1)", () => {
  it("names no company behind us in the chat's words", () => {
    expect(
      vendorsSaid([
        ...stringsOf(JSON.stringify(plane.copy), "copy"),
        ...Object.entries(plane.markets).flatMap(([id, market]) =>
          stringsOf(
            JSON.stringify({
              disclosure: market.disclosure,
              notices: market.notices,
            }),
            `markets.${id}`
          )
        ),
      ])
    ).toEqual([]);
  });

  it("names none on the site, the account page, its places or the public pages' own words", () => {
    expect(
      vendorsSaid([
        ...stringsOf(JSON.stringify(siteCopy), "site"),
        ...stringsOf(JSON.stringify(accountCopy), "account"),
        // The web's four places beside the account (WD1 to WD14).
        ...stringsOf(JSON.stringify(placesCopy), "places"),
        ...stringsOf(JSON.stringify(publicPages), "pages"),
        ...stringsOf(JSON.stringify(plane.pages), "plane.pages"),
      ])
    ).toEqual([]);
  });

  it("names none in the Privacy policy or the Terms", () => {
    const privacy = privacyPolicy("the United States");
    const terms = termsPolicy(plane.copy.terms);
    expect(
      vendorsSaid(
        [privacy, terms].flatMap((policy) =>
          policy.sections.flatMap((section) =>
            textsOf(section).map((text): [string, string] => [
              section.heading ?? "",
              text,
            ])
          )
        )
      )
    ).toEqual([]);
  });
});

/** The words a page's own source writes, with its comments and imports left out. */
function sourceWords(file: string) {
  return readFileSync(file, "utf8")
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|import\b)/u.test(line))
    .join("\n");
}

describe("the web app's and the site's own pages (LPW1)", () => {
  const pages = ["app", "web"].flatMap((root) =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter(
        (file) =>
          file.endsWith(".tsx") &&
          !file.includes("_tests") &&
          !file.includes(".test.")
      )
      .map((file) => `${root}/${file}`)
  );

  it("names no company behind us in any page's own words", () => {
    expect(pages.length).toBeGreaterThan(20);
    expect(
      pages.flatMap((file) =>
        namedIn(sourceWords(file), theirs).map((name) => `${file}: ${name}`)
      )
    ).toEqual([]);
  });
});

describe("a deletion's receipt, as they read it (LPW1)", () => {
  // As every receipt signed before 2026-11-21 holds them: each vendor by name.
  const named: ErasureReceipt = {
    version: 1,
    id: "6f4e1c9a-1111-4a2b-8c3d-0123456789ab",
    requestedAt: "2026-11-21T10:00:00.000Z",
    completedAt: "2026-11-21T10:00:05.000Z",
    market: "us",
    deleted: [{ class: "messages", count: 3 }],
    held: [{ kind: "ledger", until: "2031-11-21", linkedUntil: "2026-12-21" }],
    outside: vendors.map((vendor, index) => ({
      vendor,
      days: index % 3 === 0 ? null : index,
    })),
    channel: "telegram",
    incomplete: [],
    elsewhere: [],
  };
  const onlyTheChat = new Set([channelNameOf(named.channel)]);

  it.each([
    ["in chat", receiptSummary],
    ["on its page and when they ask for it", receiptLines],
  ] as const)("names nobody but their own chat app %s", (_where, render) => {
    const said = render({
      copy: plane.copy.rights,
      receipt: named,
      channelName: channelNameOf(named.channel),
      url: undefined,
      keyId: "key-1",
    }).join("\n");
    expect(namedIn(said, onlyTheChat)).toEqual([]);
  });

  it("still says the longest period, worked out from what they state", () => {
    const longest = Math.max(
      ...named.outside.flatMap(({ days }) => (days === null ? [] : [days]))
    );
    const said = receiptSummary({
      copy: plane.copy.rights,
      receipt: named,
      channelName: "Telegram",
      url: undefined,
    }).join("\n");
    expect(said).toContain(`within ${String(longest)} days where they say`);
  });
});
