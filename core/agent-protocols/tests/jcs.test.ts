/**
 * The JSON Canonicalization Scheme (RFC 8785) the agent card is signed over (A2A 1.0, 8.4.1), on
 * the RFC's own examples: its section 3.2.2 sample and its section 3.2.3 sort order.
 */
import { describe, expect, it } from "vitest";
import { canonicalJson } from "@core/agent-protocols/jcs";

describe("canonical JSON (RFC 8785)", () => {
  it("writes the RFC's sample exactly as section 3.2.2 shows it", () => {
    // The sample's values as JSON.parse reads them (RFC 8785, 3.2.2): its 333333333.33333329 is
    // the nearest double, 333333333.3333333; then 1E30, 4.50, 2e-3, and the string's \u escapes
    // for the euro sign, a control, a line feed, B, a quote and a backslash.
    const sample = {
      numbers: [333_333_333.333_333_3, 1e30, 4.5, 2e-3, 1e-27],
      string: '€$\u000F\nA\'B"\\\\"/',
      literals: [null, true, false],
    };
    expect(canonicalJson(sample)).toBe(
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}'
    );
  });

  it("sorts members by their names' UTF-16 code units, as section 3.2.3 does", () => {
    const written = canonicalJson({
      "€": "Euro Sign",
      "\r": "Carriage Return",
      דּ: "Hebrew Letter Dalet With Dagesh",
      "1": "One",
      "😀": "Emoji: Grinning Face",
      "\u0080": "Control",
      ö: "Latin Small Letter O With Diaeresis",
    });
    // Read in the order written: an object would put the integer-like "1" first itself.
    const values = [...written.matchAll(/:"([^"]+)"/gu)].map(
      ([, value]) => value
    );
    expect(values).toEqual([
      "Carriage Return",
      "One",
      "Control",
      "Latin Small Letter O With Diaeresis",
      "Euro Sign",
      "Emoji: Grinning Face",
      "Hebrew Letter Dalet With Dagesh",
    ]);
  });

  it("leaves no whitespace, writes -0 as 0, sorts nested objects and keeps arrays in order", () => {
    expect(canonicalJson({ b: [3, 1, { z: 1, a: -0 }], a: { y: "x" } })).toBe(
      '{"a":{"y":"x"},"b":[3,1,{"a":0,"z":1}]}'
    );
  });

  it("refuses a number JSON cannot hold, rather than write null", () => {
    expect(() => canonicalJson({ n: Number.NaN })).toThrow(RangeError);
    expect(() => canonicalJson([Number.POSITIVE_INFINITY])).toThrow(RangeError);
  });
});
