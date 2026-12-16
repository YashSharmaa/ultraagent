/** The clocks on the real seeds, for the markets they reach. Not legal advice. */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { regimeTable } from "@config/regimes";
import { incidentClocks } from "@core/compliance/incident";
import type { IncidentClock } from "@core/compliance/incident";

const noticedAt = Date.parse("2026-11-10T12:00:00Z"); // A Tuesday.
const hours = (count: number) => noticedAt + count * 60 * 60 * 1000;
const days = (count: number) => hours(count * 24);

function forMarket(market: string, at = noticedAt): readonly IncidentClock[] {
  const config = controlPlane.markets[market];
  if (!config) throw new Error(`No market "${market}".`);
  return incidentClocks({
    regimes: regimeTable,
    markets: [{ id: market, regimes: config.regimes }],
    noticedAt: at,
  });
}

function toldBy(clocks: readonly IncidentClock[], to: string) {
  return clocks.find((entry) => entry.to === to)?.deadlineAt;
}

describe("the real seeds", () => {
  it("gives India's CERT-In 6 hours, the shortest in the plan", () => {
    const clocks = forMarket("in");
    expect(toldBy(clocks, "CERT-In")).toBe(hours(6));
    const numbered = clocks.flatMap((entry) =>
      entry.deadlineAt === null ? [] : [entry.deadlineAt]
    );
    expect(Math.min(...numbered)).toBe(hours(6));
  });

  it("does not ask for DPDP's clock yet, and does once it starts", () => {
    expect(forMarket("in").map((entry) => entry.to)).not.toContain(
      "Data Protection Board of India"
    );
    expect(
      forMarket("in", Date.parse("2027-05-13T12:00:00Z")).map(
        (entry) => entry.to
      )
    ).toContain("Data Protection Board of India");
  });

  it("gives the Vermont attorney general 14 business days, ahead of 30 calendar days", () => {
    const clocks = forMarket("us");
    expect(toldBy(clocks, "Affected US residents")).toBe(days(30));
    // Two full weeks and four days from a Tuesday land on the Monday three weeks on.
    expect(toldBy(clocks, "Vermont attorney general")).toBe(days(20));
  });

  it("gives Brazil's ANPD 3 working days", () => {
    expect(toldBy(forMarket("br"), "ANPD")).toBe(days(3));
  });

  it("gives Europe 72 hours, and the UK its own", () => {
    expect(
      toldBy(
        forMarket("eu"),
        "The competent data protection authority, possibly several"
      )
    ).toBe(hours(72));
    expect(toldBy(forMarket("uk"), "ICO")).toBe(hours(72));
  });

  it("lists Quebec's regulator for Canada, because the seed is on its country", () => {
    expect(forMarket("ca").map((entry) => entry.to)).toContain(
      "Commission d'accès à l'information (Québec)"
    );
  });

  // A seed that gives a number has to be read as that number, or the clock is ours.
  it("agrees with the words of every breach seed that states a figure", () => {
    const figure = /(\d+)\s+(hours|calendar days|working days|business days)/u;
    const units = new Map([
      ["hours", "hours"],
      ["calendar days", "calendar_days"],
      ["working days", "business_days"],
      ["business days", "business_days"],
    ]);
    const stated = regimeTable.flatMap(({ id, obligations }) =>
      obligations.flatMap((entry) => {
        const found = entry.deadline ? figure.exec(entry.deadline) : null;
        return entry.category === "breach" && found?.[1] && found[2]
          ? [
              {
                key: `${id}/${entry.id}`,
                amount: Number(found[1]),
                unit: units.get(found[2]),
                clocks: entry.clocks ?? [],
              },
            ]
          : [];
      })
    );
    expect(stated.length).toBeGreaterThan(20);
    expect(
      stated
        .filter(
          ({ amount, unit, clocks }) =>
            !clocks.some(
              (clock) => clock.amount === amount && clock.unit === unit
            )
        )
        .map(({ key }) => key)
    ).toEqual([]);
  });

  it("gives every blocking breach duty with someone to tell a clock", () => {
    const noClockOnPurpose = new Set([
      // These say what a breach is and how to keep keys, not who to tell.
      "us-state-breach/credentials-count",
      "us-ftc-hbnr/unauthorized-disclosure-is-breach",
    ]);
    const missing = regimeTable.flatMap(({ id, obligations, status }) =>
      obligations.flatMap((entry) => {
        const key = `${id}/${entry.id}`;
        return entry.category === "breach" &&
          entry.blocksLive &&
          status !== "proposed" &&
          !noClockOnPurpose.has(key) &&
          (entry.clocks?.length ?? 0) === 0
          ? [key]
          : [];
      })
    );
    expect(missing).toEqual([]);
  });
});
