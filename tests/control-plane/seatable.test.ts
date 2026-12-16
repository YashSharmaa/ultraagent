/**
 * What the file reads every market as for a closed-beta place (decisions CBA2 and CBA14, the
 * founder's ruling of 2026-12-07), walked over every real market of the built plane: refused where a
 * sanctions regime reaches it, fully or partly, where the model vendor refuses it, or where it is no
 * country's market; the person's own market where its law was read, its data policy is the default's
 * and nothing holds it; and a seat in the market of places alone for everything else, held markets,
 * a stricter reading of residency and vendor-unconfirmed countries included. The whole table is
 * pinned, so a change to the country table that moves a market fails here loudly and is read on
 * purpose.
 */
import { describe, expect, it } from "vitest";
import controlPlane, { filePlaceReading } from "@config/control-plane";
import { countryTable } from "@config/regimes";

const home = Object.entries(controlPlane.markets).find(
  ([, market]) => market.placesOnly
);
const seatsFrom = home?.[1].beta.seatsFrom ?? [];
const entries = Object.keys(controlPlane.markets).filter((id) => id !== "dev");

function byReading() {
  const groups: Record<string, string[]> = {};
  for (const id of entries.toSorted()) {
    (groups[filePlaceReading(id).kind] ??= []).push(id);
  }
  return groups;
}

describe("what the file reads every market as for a place (CBA2, CBA14)", () => {
  it("is one market of places alone, named closed-beta, reachable from no number", () => {
    expect(
      Object.entries(controlPlane.markets)
        .filter(([, market]) => market.placesOnly)
        .map(([id]) => id)
    ).toEqual(["closed-beta"]);
    const market = controlPlane.markets["closed-beta"];
    expect(market?.countries).toEqual([]);
    expect(market?.status).toBe("waitlist");
    expect(market?.beta.inviteCap).toBe(10);
    expect(market?.payments.railsAt).toEqual([]);
    expect(market?.decline.mode).toBe("no_capture");
    expect(market?.regimes).toContain("local-law-unreviewed");
  });

  it("reads all 218 entries as exactly this table, Kosovo's own row among the sanctioned (OBR2)", () => {
    const groups = byReading();
    expect(entries).toHaveLength(218);
    expect(groups.own?.join(",")).toBe(
      "ae,ar,au,ca,cl,co,eg,id,il,in,jp,ke,kr,ma,mx,my,ng,nz,ph,sg,th,tw,us,us-ca,us-co,us-ny,vn,za"
    );
    expect(groups.seatable).toHaveLength(146);
    expect(groups.sanctions?.join(",")).toBe(
      "af,al,ba,bi,by,cd,cf,cn,cu,gn,gt,gw,hk,ht,iq,ir,kp,lb,ly,md,me,mk,ml,mm,ne,ni,rs,ru,sd,so,ss,sy,tn,tr,ua,ve,xk,ye,zw"
    );
    expect(groups.vendor).toEqual(["mo"]);
    expect(groups.not_a_country).toEqual([
      "__default__",
      "__deny__",
      "__held__",
      "closed-beta",
    ]);
    expect(groups.denied).toBeUndefined();
  });

  it("seats every held market, Brazil's stricter residency and every vendor-unconfirmed country, with the 108 of round one", () => {
    for (const id of [
      "eu",
      "uk",
      "ch",
      "fr-overseas",
      "ca-qc",
      "kz",
      "tm",
      "uz",
      "sa",
      "br",
      "pr",
      "gu",
      "ai",
      "gh",
      "et",
      "lk",
    ]) {
      expect({ id, reading: filePlaceReading(id).kind }).toEqual({
        id,
        reading: "seatable",
      });
      expect(seatsFrom).toContain(id);
    }
    expect(seatsFrom).toEqual(byReading().seatable);
  });

  it("refuses exactly the sanctioned (fully or partly), vendor-refused and no-country entries, read from the country table itself", () => {
    const refusedByTable = entries.filter((id) => {
      const countries = controlPlane.markets[id]?.countries ?? [];
      const rows = countryTable.filter((row) => countries.includes(row.iso2));
      return (
        countries.length === 0 ||
        rows.some(
          (row) => row.sanctioned !== "none" || row.openaiSupported === false
        )
      );
    });
    const refused = entries.filter((id) => {
      const { kind } = filePlaceReading(id);
      return kind !== "seatable" && kind !== "own";
    });
    expect(refused.toSorted()).toEqual(refusedByTable.toSorted());
    // 43, and Kosovo's own row since OBR2.
    expect(refused).toHaveLength(44);
    expect(filePlaceReading("tr")).toMatchObject({ kind: "sanctions" });
    expect(filePlaceReading("ru")).toMatchObject({ kind: "sanctions" });
    expect(filePlaceReading("ua")).toMatchObject({ kind: "sanctions" });
  });

  it("carries each reading in the plane, where the cell's allowance reads it", () => {
    const disagree = entries.filter((id) => {
      const { kind } = filePlaceReading(id);
      const carried = controlPlane.markets[id]?.beta.reading;
      return (
        carried !==
        (kind === "seatable" ? "seat" : kind === "own" ? "own" : "refused")
      );
    });
    expect(disagree).toEqual([]);
  });
});
