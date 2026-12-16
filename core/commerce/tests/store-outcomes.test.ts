/**
 * The line on stores a shopping job could not use (SH-13, F09), read off each store job's record:
 * sold out, not delivering to their PIN, or a job that failed before it read its store. Made-up
 * stores and pages.
 */
import { describe, expect, it } from "vitest";
import {
  missedStoresLine,
  missedStoresOf,
  unreachedStoresLine,
} from "@core/commerce/store-outcomes";
import { taskCopySchema } from "@core/control-plane/types";
import type { EvidenceItem } from "@core/orchestration/report";

/** The line's words as the copy schema gives them. */
const copy = taskCopySchema.parse({});

const read = (id: string, url: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url,
  text,
});

describe("the stores it couldn't use (SH-13)", () => {
  const cots = read(
    "e1",
    "https://www.babies.example/crib",
    "Comfy Baby Crib\n₹8,999\nAdd to cart"
  );
  const soldOut = read(
    "e2",
    "https://cribs.example/wooden-cot",
    "Wooden Cot\n₹12,999\nSold out\nNotify me"
  );
  const noPin = read(
    "e3",
    "https://kids.example/cot",
    "Swing Cot ₹6,499\nSorry, this item is not deliverable to your pincode 560001.\nAdd to cart"
  );
  const sizeGone = read(
    "e4",
    "https://shop.example/cot",
    "Cot ₹7,999\nSize L sold out\nAdd to cart"
  );

  it("names each store by why, from every job's record, and leaves the card's stores out", () => {
    const missed = missedStoresOf(
      [
        { evidence: [cots, soldOut], failed: false },
        { evidence: [noPin, sizeGone], failed: false },
        // A job sent to a store that failed before reading it.
        { evidence: [], failed: true, site: "bigstore.example" },
      ],
      new Set(["babies.example"])
    );
    expect(missed).toEqual([
      { site: "cribs.example", why: "out_of_stock" },
      { site: "kids.example", why: "no_delivery" },
      { site: "bigstore.example", why: "unchecked" },
    ]);
    expect(missedStoresLine(missed, copy)).toBe(
      "Of the stores I checked, kids.example does not deliver to your PIN, cribs.example was out of stock and bigstore.example couldn't be checked."
    );
  });

  it("says nothing when every store was used, or a store is said already as refusing", () => {
    expect(
      missedStoresLine(
        missedStoresOf(
          [{ evidence: [cots, sizeGone], failed: false }],
          new Set()
        ),
        copy
      )
    ).toBeUndefined();
    expect(
      missedStoresOf(
        [{ evidence: [], failed: true, site: "refused.example" }],
        new Set(["refused.example"])
      )
    ).toEqual([]);
    // A job that ended well names no store as not checked.
    expect(
      missedStoresOf(
        [{ evidence: [], failed: false, site: "x.example" }],
        new Set()
      )
    ).toEqual([]);
  });

  it("puts two stores of one kind in one clause", () => {
    expect(
      missedStoresLine(
        [
          { site: "a.example", why: "out_of_stock" },
          { site: "b.example", why: "out_of_stock" },
        ],
        copy
      )
    ).toBe(
      "Of the stores I checked, a.example and b.example were out of stock."
    );
  });

  it("reads a store's last page past a photo kept from its pages, a pick's or a page's own (OPA2)", () => {
    const photo = (source: string): EvidenceItem => ({
      ...soldOut,
      id: `p-${source}`,
      source,
      text: "A photo from this page goes to them with the result, showing:\nWooden Cot",
    });
    for (const source of ["show_photo", "page_picture"]) {
      expect(
        missedStoresOf(
          [{ evidence: [soldOut, photo(source)], failed: false }],
          new Set()
        )
      ).toEqual([{ site: "cribs.example", why: "out_of_stock" }]);
    }
  });
});

describe("a store they named that the job never got to (SXSY3-4)", () => {
  it("is said in one line, as run 12's Amazon India never was", () => {
    // Run 12: Flipkart and Croma said as refusing us, Amazon India named and never tried.
    const unreached = ["amazon.in", "flipkart.com", "croma.com"].filter(
      (site) => !new Set(["flipkart.com", "croma.com"]).has(site)
    );
    expect(unreachedStoresLine(unreached, copy)).toBe(
      "I couldn't check amazon.in this time."
    );
    expect(unreachedStoresLine(["a.example", "b.example"], copy)).toBe(
      "I couldn't check a.example and b.example this time."
    );
    expect(unreachedStoresLine([], copy)).toBeUndefined();
  });
});
