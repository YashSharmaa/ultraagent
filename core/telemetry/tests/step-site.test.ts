/**
 * BW22: a step's `site_domain` from the address the step acted on, as `browser_act` fills it. A
 * host never brings a subdomain, a path, a query, the address's user part or an address by
 * number; an internationalised name comes as its ASCII form, and an address with no host (data,
 * file, about, javascript, blob) brings nothing.
 */
import { describe, expect, it } from "vitest";
import { hostOfAddress } from "../../browser/domains";
import { stepSiteOf } from "../../browser/step-records";
import { closeCounterSpan } from "../counters";
import { sanitizeAttributes } from "../sanitize";

const siteOfAddress = (address: string) => stepSiteOf(hostOfAddress(address));

function kept(value: string) {
  const cleaned = sanitizeAttributes({ site_domain: value }).clean;
  return closeCounterSpan("browser.step", cleaned).clean.site_domain;
}

describe("a step's site, from the address it acted on (BW22)", () => {
  it("is the registrable domain alone, or nothing", () => {
    const sites = Object.fromEntries(
      [
        "https://cheap-flights-to-paris.search.example.com/q?x=1",
        "https://john.doe@shop.example.com/path?email=a@b.com",
        "https://192.168.1.1/x",
        "https://[::1]/x",
        "https://0x7f.1/",
        "https://münchen.de/path",
        "data:text/html,<p>their words</p>",
        "file:///Users/someone/Documents/taxes-2026.pdf",
        "about:blank",
        "javascript:alert(1)",
        "blob:https://shop.example.com/uuid",
        "https://localhost:3000/",
        "https://alice.github.io/diary",
        `https://${"a".repeat(63)}.${"b".repeat(63)}.co.uk/`,
      ].map((address) => [address, siteOfAddress(address) ?? null])
    );
    expect(Object.values(sites)).toEqual([
      "example.com",
      "example.com",
      null,
      null,
      null,
      "xn--mnchen-3ya.de",
      null,
      null,
      null,
      null,
      null,
      null,
      "github.io",
      `${"b".repeat(63)}.co.uk`,
    ]);
    // Whatever it gives is kept whole by the span's own closure, so nothing it gives is a canary.
    const given = Object.values(sites).filter((site) => site !== null);
    expect(given.map((site) => kept(site))).toEqual(given);
  });
});
