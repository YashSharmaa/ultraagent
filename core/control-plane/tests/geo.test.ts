import { describe, expect, it } from "vitest";
import { geoAllowed, geoWithin } from "@core/control-plane/geo";

describe("geoWithin", () => {
  it("never lets unknown or unresolved claims through, even under GLOBAL", () => {
    expect(geoWithin("UNKNOWN", "GLOBAL")).toBe(false);
    expect(geoWithin("CELL", "GLOBAL")).toBe(false);
    expect(geoWithin("NONE", "GLOBAL")).toBe(false);
  });

  it("lets a narrower claim satisfy a wider allowance", () => {
    expect(geoWithin("country:DE", "EU")).toBe(true);
    expect(geoWithin("country:DE", "EEA+CH")).toBe(true);
    expect(geoWithin("EU", "EEA+CH")).toBe(true);
    expect(geoWithin("US", "GLOBAL")).toBe(true);
    expect(geoWithin("country:AU", "AU")).toBe(true);
    expect(geoWithin("AU", "country:AU")).toBe(true);
    expect(geoWithin("country:GB", "UK")).toBe(true);
    expect(geoWithin("country:UK", "UK")).toBe(true);
  });

  it("never lets a wider claim satisfy a narrower allowance", () => {
    expect(geoWithin("GLOBAL", "US")).toBe(false);
    expect(geoWithin("EEA+CH", "EU")).toBe(false);
    expect(geoWithin("EU", "country:DE")).toBe(false);
    expect(geoWithin("country:CH", "EU")).toBe(false);
    expect(geoWithin("country:US", "EU")).toBe(false);
    expect(geoWithin("UK", "EU")).toBe(false);
    expect(geoWithin("APAC", "AU")).toBe(false);
  });

  it("knows who is in APAC, so a rule that forbids it reaches them", () => {
    expect(geoWithin("APAC", "APAC")).toBe(true);
    expect(geoWithin("country:SG", "APAC")).toBe(true);
    expect(geoWithin("country:AU", "APAC")).toBe(true);
    expect(geoWithin("country:US", "APAC")).toBe(false);
    expect(geoWithin("APAC", "country:SG")).toBe(false);
  });

  it("checks a whole allow-list", () => {
    expect(geoAllowed("US", ["EU", "US"])).toBe(true);
    expect(geoAllowed("GLOBAL", ["EU", "US"])).toBe(false);
    expect(geoAllowed("US", [])).toBe(false);
  });
});
