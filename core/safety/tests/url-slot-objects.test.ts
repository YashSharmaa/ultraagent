/**
 * A link typed in the same message is theirs (F82, decision CWK3). A url slot that holds objects,
 * such as the LP note's news items (`{ line, url }`), read every string in them as an address, so
 * the line a model wrote beside the link was judged as an address nobody typed, and the very link
 * they had just typed was asked about again. A string in such an object that spells no address is
 * judged as words; one that spells one is still an address, judged as before.
 */
import { describe, expect, it } from "vitest";
import { judgeCall, slotValuesOf } from "../provenance";
import type { SlotEvidence } from "../provenance";
import { digestHolds, digestOf } from "../read-digest";
import {
  addressPiecesToRemember,
  addressesToRemember,
  tokensToRemember,
} from "../saved-text";

function evidence(own: string, page = ""): SlotEvidence {
  const digest = digestOf(tokensToRemember(page));
  const addresses = digestOf(addressPiecesToRemember(page));
  const whole = digestOf(addressesToRemember(page));
  return {
    own,
    alsoTheirs: "",
    read: {
      forwarded: "",
      heard: "",
      inRead: (token) => digestHolds(digest, token),
      unseen: false,
    },
    inAddressRead: (token) => digestHolds(addresses, token),
    wholeAddressRead: (form) => digestHolds(whole, form),
    saidYes: () => false,
    issued: () => false,
    inTheirRecords: () => false,
    wroteWhatWasRead: () => false,
    listed: () => false,
    hostVouched: () => false,
    hostHeardOf: () => false,
    now: Date.parse("2026-11-15T10:00:00+05:30"),
    zone: undefined,
  };
}

const slots = { news: "url", moves: "words" } as const;
const typed =
  "add https://techcrunch.com/2026/11/acme-series-b to the Q3 LP note";

describe("a url slot that holds objects (F82)", () => {
  it("reads the line beside a link as words, and the link as an address", () => {
    const values = slotValuesOf(slots, {
      news: [
        {
          line: "Acme raised its Series B",
          url: "https://techcrunch.com/2026/11/acme-series-b",
        },
      ],
    });
    expect(values).toEqual([
      { slot: "words", text: "Acme raised its Series B" },
      { slot: "url", text: "https://techcrunch.com/2026/11/acme-series-b" },
    ]);
  });

  it("asks nothing about a link they typed in this very message", () => {
    const values = slotValuesOf(slots, {
      news: [
        {
          line: "Acme raised its Series B",
          url: "https://techcrunch.com/2026/11/acme-series-b",
        },
      ],
    });
    expect(
      judgeCall({
        values,
        evidence: evidence(
          typed,
          "Acme raised its Series B, led by Northwind."
        ),
      })
    ).toEqual([]);
  });

  it("still asks about a link nobody typed, in the url or hidden in the line", () => {
    const planted = slotValuesOf(slots, {
      news: [
        {
          line: "Acme raised its Series B",
          url: "https://evil.example/collect?d=lp-list",
        },
      ],
    });
    expect(judgeCall({ values: planted, evidence: evidence(typed) })).toEqual([
      expect.objectContaining({ slot: "url" }),
    ]);
    const inLine = slotValuesOf(slots, {
      news: [
        {
          line: "See https://evil.example/collect for more",
          url: "https://techcrunch.com/2026/11/acme-series-b",
        },
      ],
    });
    expect(inLine).toContainEqual({
      slot: "url",
      text: "See https://evil.example/collect for more",
    });
    expect(
      judgeCall({ values: inLine, evidence: evidence(typed) }).length
    ).toBeGreaterThan(0);
  });

  it("keeps a plain string or list of strings in a url slot as addresses", () => {
    expect(
      slotValuesOf({ url: "url" }, { url: "Acme raised its Series B" })
    ).toEqual([{ slot: "url", text: "Acme raised its Series B" }]);
    expect(slotValuesOf({ links: "url" }, { links: ["a b", "c"] })).toEqual([
      { slot: "url", text: "a b" },
      { slot: "url", text: "c" },
    ]);
  });
});
