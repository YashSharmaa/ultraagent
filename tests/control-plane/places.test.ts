/**
 * The closed beta's places as live settings under the file's one ceiling (decisions CBA8 to
 * CBA14): a place in any market the file does not refuse (sanctioned fully or partly, refused by the
 * model vendor, no country's market), kept in its own market with every rule of its own where the
 * file reads it so, and seated in the market of places alone otherwise, held markets included; the
 * cell's own places only for a market the file reads as taking places there; no place spent where a
 * rail that moves money is on; and each tester's own terms at the gate and in their day's spend. Real
 * config, real composition, made-up people.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane, { filePlaceReading } from "@config/control-plane";
import { closedBeta } from "@config/settings";
import {
  grantAcceptRefusal,
  placeFor,
  crisisResourceFor,
} from "@core/beta/invite";
import { decideCell, railsOpenIn } from "@core/control-plane/decide";
import { jsonValueSchema } from "@core/control-plane/types";
import type {
  ControlPlane,
  Decision,
  JsonValue,
} from "@core/control-plane/types";
import { subjectHash } from "@shared/identity/subject-hash";
import { everySignoff, readEverySignoff } from "@tests/helpers/compliance";
import { backupPlaceItems } from "../../scripts/ctl/observability-checks";

const now = Date.parse("2026-12-07T12:00:00Z");
const tester = subjectHash("telegram", "7001");
const founderLevel = subjectHash("telegram", "7002");

/** The cell the single host states, with the allowance derive emits since CBA9. */
const auCell = {
  id: "au-1",
  atRest: "AU",
  metadata: "AU",
  backups: [{ id: "backup-machine", atRest: "country:IN" }],
  infrastructure: ["host", "edge"],
  placesAtInternal: true,
} satisfies JsonValue;

function composed(
  rows: Readonly<Record<string, JsonValue>>,
  env: Readonly<Record<string, JsonValue>> = { cell: auCell }
) {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => now,
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve(
        Object.entries(rows).map(([path, value]) => ({ path, value }))
      ),
    readEnv: (name) =>
      name === "CONTROL_PLANE_OVERRIDES" ? JSON.stringify(env) : undefined,
    readSpend: () => Promise.resolve({ knownMicros: 0, unknownCalls: 0 }),
  });
}

async function planeOf(
  rows: Readonly<Record<string, JsonValue>>,
  env?: Readonly<Record<string, JsonValue>>
) {
  const { plane, rejected } = await composed(rows, env).source.effective();
  return { plane, rejected };
}

/** The release doctor's backup check (RBB3), as it reads the running plane. */
function backupStops(plane: ControlPlane) {
  return backupPlaceItems(plane, plane.cell.backups ?? [])
    .filter((item) => item.stops)
    .map((item) => item.market);
}

function at(decision: Decision) {
  return decision.reasons.some((reason) => reason.code.startsWith("market."))
    ? "turned away"
    : "let in";
}

describe("where one command puts a place, as the file reads each market (CBA8, CBA14)", () => {
  const world = (plane: ControlPlane) => ({
    plane,
    signoffs: readEverySignoffNow(),
    now,
  });
  const room = { taken: 0, ceiling: closedBeta.placesCeiling };

  it("places a law-read market's number in its own market, raising it from waitlist, and never seats it", () => {
    for (const own of ["us", "us-ny", "ng", "ke", "za", "ae", "jp", "kr"]) {
      const choice = placeFor({
        world: world(controlPlane),
        own,
        reading: filePlaceReading(own).kind,
        everywhere: room,
      });
      expect({ own, choice }).toEqual({
        own,
        choice: { market: own, seatedFrom: undefined, raise: true },
      });
    }
  });

  it("seats a held market, a stricter reading of residency and a vendor-unconfirmed country with nothing of their own market opened, and refuses a sanctioned or vendor-refused one always (CBA14)", async () => {
    // As the host's derive states it: Québec stands at internal there, held all the same.
    const { plane } = await planeOf({
      "markets.closed-beta.status": "internal",
      "markets.ca-qc.status": "internal",
    });
    const place = (own: string) =>
      placeFor({
        world: world(plane),
        own,
        reading: filePlaceReading(own).kind,
        everywhere: room,
      });
    for (const own of [
      "eu",
      "uk",
      "ch",
      "fr-overseas",
      "kz",
      "tm",
      "uz",
      "sa",
      "ca-qc",
      "br",
      "pr",
      "gu",
      "gh",
    ]) {
      expect({ own, choice: place(own) }).toEqual({
        own,
        choice: { market: "closed-beta", seatedFrom: own, raise: false },
      });
    }
    for (const own of [
      "ua",
      "tr",
      "ml",
      "ru",
      "ir",
      "cn",
      "mo",
      "__default__",
      "__held__",
    ]) {
      expect({ own, choice: place(own) }).toEqual({
        own,
        choice: { refusal: "beta.file_refuses", market: own },
      });
    }
  });

  it("refuses every place past the file's one ceiling, in every market together", () => {
    const full = {
      taken: closedBeta.placesCeiling,
      ceiling: closedBeta.placesCeiling,
    };
    for (const own of ["us", "gh"]) {
      const choice = placeFor({
        world: world(controlPlane),
        own,
        reading: filePlaceReading(own).kind,
        everywhere: full,
      });
      expect("refusal" in choice ? choice.refusal : "placed").toBe(
        own === "gh" ? "beta.market_closed_to_testers" : "beta.ceiling_reached"
      );
    }
  });
});

describe("a place in a market at internal whose own cap is nought, at the spend (CBA8)", () => {
  const invite = {
    market: "us",
    expiresAt: now + 86_400_000,
    acceptedAt: undefined,
    revokedAt: undefined,
    issuedBy: "test-operator",
  };

  it("is spent under the ceiling and refused at it; a code's place still needs the market's cap", async () => {
    const { plane } = await planeOf({ "markets.us.status": "internal" });
    const world = { plane, signoffs: readEverySignoffNow(), now };
    expect(
      grantAcceptRefusal({
        world,
        invite,
        market: "us",
        accepted: 0,
        everywhere: { taken: 3, ceiling: closedBeta.placesCeiling },
        railsOn: false,
      })
    ).toBeUndefined();
    expect(
      grantAcceptRefusal({
        world,
        invite,
        market: "us",
        accepted: 0,
        everywhere: {
          taken: closedBeta.placesCeiling,
          ceiling: closedBeta.placesCeiling,
        },
        railsOn: false,
      })
    ).toBe("beta.ceiling_reached");
    expect(
      grantAcceptRefusal({
        world,
        invite,
        market: "us",
        accepted: 0,
        railsOn: false,
      })
    ).toBe("beta.no_invites_here");
  });

  it("is never spent where a rail that moves money is on, and the place is left unspent (CBA14)", async () => {
    const rails = {
      "markets.us.status": "internal",
      "markets.us.payments.railsAt": ["internal"],
      "markets.us.features.paymentRails": true,
    } satisfies Readonly<Record<string, JsonValue>>;
    const { plane, rejected } = await planeOf(rails);
    expect(rejected).toEqual([]);
    const everywhere = { taken: 0, ceiling: closedBeta.placesCeiling };
    expect(railsOpenIn(plane, "us")).toBe(true);
    expect(
      grantAcceptRefusal({
        world: { plane, signoffs: readEverySignoffNow(), now },
        invite,
        market: "us",
        accepted: 0,
        everywhere,
        railsOn: railsOpenIn(plane, "us"),
      })
    ).toBe("beta.rails_on");
  });

  it("lets the listed tester in at the gate, a door's call and a tool's", async () => {
    const composition = composed({
      "markets.ng.status": "internal",
      "markets.ng.beta.allowlist": [tester],
    });
    const { rejected } = await composition.source.effective();
    expect(rejected).toEqual([]);
    const stack = composition.stackFor("ng");
    const ctl = {
      market: "ng",
      signal: new AbortController().signal,
      correlationHash: tester,
    };
    expect(
      at(
        await stack.authorize(
          { port: "channel", channel: "telegram", adapter: "telegram" },
          ctl
        )
      )
    ).toBe("let in");
  });
});

describe("the cell's own places for a market at internal (CBA9, CBA14)", () => {
  it("widens a market with no law read about residency once it stands at internal, with no hand edit, and the doctor's backup check passes", async () => {
    const { plane, rejected } = await planeOf({
      "markets.ng.status": "internal",
    });
    expect(rejected).toEqual([]);
    expect(plane.markets.ng?.dataPolicy.allowAtRestIn).toEqual([
      "US",
      "AU",
      "country:IN",
    ]);
    expect(plane.markets.ng?.dataPolicy.allowMetadataIn).toEqual([
      "US",
      "GLOBAL",
      "AU",
    ]);
    expect(decideCell(plane, "ng")).toEqual([]);
    expect(backupStops(plane)).toEqual([]);
  });

  it("widens nothing without the cell's allowance, and the doctor stops as on 7 December", async () => {
    const { plane } = await planeOf(
      { "markets.ng.status": "internal" },
      { cell: { ...auCell, placesAtInternal: false } }
    );
    expect(plane.markets.ng?.dataPolicy.allowAtRestIn).toEqual(["US"]);
    expect(decideCell(plane, "ng").map((reason) => reason.code)).toContain(
      "cell.at_rest_not_allowed"
    );
    expect(backupStops(plane)).toContain("ng");
  });

  it("widens no market below internal, none with a hold, and none a row tightened", async () => {
    const { plane } = await planeOf({
      "markets.gh.status": "internal",
      "markets.gh.dataPolicy.allowAtRestIn": [],
      "markets.kz.status": "internal",
    });
    expect(plane.markets.ng?.dataPolicy.allowAtRestIn).toEqual(["US"]);
    expect(plane.markets.gh?.dataPolicy.allowAtRestIn).toEqual([]);
    expect(plane.markets.kz?.dataPolicy.allowAtRestIn).toEqual(["country:KZ"]);
  });

  it("refuses a row that raises a refused market at all, never widens a stricter reading, and the doctor stops on that (CBA14)", async () => {
    const { plane, rejected } = await planeOf({
      "markets.ua.status": "internal",
      "markets.ml.status": "internal",
      "markets.af.status": "internal",
      "markets.br.status": "internal",
    });
    expect(rejected.flatMap((layer) => layer.paths).toSorted()).toEqual([
      "markets.af.status",
      "markets.ml.status",
      "markets.ua.status",
    ]);
    for (const id of ["ua", "ml", "af"]) {
      expect(plane.markets[id]?.beta.reading).toBe("refused");
      expect(plane.markets[id]?.status).toBe("waitlist");
      expect(plane.markets[id]?.dataPolicy.allowAtRestIn).toEqual(["US"]);
    }
    expect(plane.markets.br?.dataPolicy.allowAtRestIn).toEqual(["country:BR"]);
    expect(backupStops(plane)).toEqual(["br"]);
  });

  it("refuses an env entry that raises a refused market, data policy and list beside it, so nobody is served there (CBA14)", async () => {
    for (const id of ["ua", "tr", "ml", "iq", "rs"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One market at a time.
      const { plane, rejected } = await planeOf(
        {},
        {
          cell: auCell,
          [`markets.${id}.status`]: "internal",
          [`markets.${id}.dataPolicy.allowAtRestIn`]: [
            "US",
            "AU",
            "country:IN",
          ],
          [`markets.${id}.dataPolicy.allowMetadataIn`]: ["US", "GLOBAL", "AU"],
          [`markets.${id}.beta.allowlist`]: [tester],
        }
      );
      expect(rejected.flatMap((layer) => layer.paths)).toContain(
        `markets.${id}.status`
      );
      expect(plane.markets[id]?.status).not.toBe("internal");
    }
  });

  it("widens a founders' own capped market (et) and the market of places alone, never a seat market with no cap of its own", async () => {
    const { plane } = await planeOf({
      "markets.et.status": "internal",
      "markets.closed-beta.status": "internal",
      "markets.gh.status": "internal",
    });
    expect(plane.markets.et?.dataPolicy.allowAtRestIn).toEqual([
      "US",
      "AU",
      "country:IN",
    ]);
    expect(plane.markets["closed-beta"]?.dataPolicy.allowAtRestIn).toEqual([
      "US",
      "AU",
      "country:IN",
    ]);
    expect(plane.markets.gh?.dataPolicy.allowAtRestIn).toEqual(["US"]);
    expect(backupStops(plane)).toEqual(["gh"]);
  });

  it("refuses a row or an env entry that changes what the file reads a market as", async () => {
    const byRow = await planeOf({ "markets.ua.beta.reading": "own" });
    expect(byRow.rejected.flatMap((layer) => layer.paths)).toContain(
      "markets.ua.beta.reading"
    );
    expect(byRow.plane.markets.ua?.beta.reading).toBe("refused");
    const byEnv = await planeOf(
      {},
      { cell: auCell, "markets.gh.beta.reading": "own" }
    );
    expect(byEnv.rejected.flatMap((layer) => layer.paths)).toContain(
      "markets.gh.beta.reading"
    );
  });
});

describe("each tester's own terms (CBA12)", () => {
  const rows = {
    "markets.ng.status": "internal",
    "markets.ng.beta.allowlist": [tester, founderLevel],
    "markets.ng.beta.terms": jsonValueSchema.parse({
      [tester]: { dayMicros: 2_000_000, off: ["imageGeneration"] },
      [founderLevel]: { level: "founder" },
    }),
  } satisfies Readonly<Record<string, JsonValue>>;

  it("spends a founder-level tester's day as the founders', a tester's own day below it, and never above the market's", async () => {
    const composition = composed(rows);
    const { plane } = await composition.source.effective();
    // ng names no day of its own, so the file's founder-level day is the bound.
    expect(plane.markets.ng?.spend).toBeUndefined();
    const marketDay = closedBeta.founderLevelDayMicros;
    expect(composition.spendFor("ng", founderLevel)?.ceilingMicros).toBe(
      marketDay
    );
    expect(composition.spendFor("ng", tester)?.ceilingMicros).toBe(2_000_000);
    const above = composed({
      ...rows,
      "markets.ng.beta.terms": {
        [tester]: { dayMicros: 90_000_000 },
      },
    });
    await above.source.effective();
    expect(above.spendFor("ng", tester)?.ceilingMicros).toBe(marketDay);
  });

  it("turns a paused tester away at the gate, and refuses a feature turned off for them alone", async () => {
    const paused = composed({
      ...rows,
      "markets.ng.beta.terms": { [tester]: { paused: true } },
    });
    await paused.source.effective();
    const ctl = {
      market: "ng",
      signal: new AbortController().signal,
      correlationHash: tester,
    };
    expect(
      at(
        await paused
          .stackFor("ng")
          .authorize(
            { port: "channel", channel: "telegram", adapter: "telegram" },
            ctl
          )
      )
    ).toBe("turned away");
    const off = composed(rows);
    await off.source.effective();
    const refused = await off
      .stackFor("ng")
      .authorize({ port: "llm", features: ["imageGeneration"] }, ctl);
    expect(refused.reasons.map((reason) => reason.code)).toContain(
      "toggle.feature_off_for_person"
    );
    const founders = await off
      .stackFor("ng")
      .authorize(
        { port: "llm", features: ["imageGeneration"] },
        { ...ctl, correlationHash: founderLevel }
      );
    expect(founders.reasons.map((reason) => reason.code)).not.toContain(
      "toggle.feature_off_for_person"
    );
  });

  it("gives a seated person their own country's crisis line where its file names one, and the market's where it names none", async () => {
    const { plane } = await planeOf({
      "markets.closed-beta.status": "internal",
      "markets.closed-beta.beta.allowlist": [tester],
      "markets.closed-beta.beta.seats": { [tester]: "gh" },
    });
    // No seatable market's file names a line today, so a seated person hears the generic one.
    expect(crisisResourceFor(plane, "closed-beta", tester)).toBeNull();
    const gh = plane.markets.gh;
    if (!gh) throw new Error("No gh market.");
    const named: ControlPlane = {
      ...plane,
      markets: {
        ...plane.markets,
        gh: { ...gh, safety: { ...gh.safety, crisisResource: "112" } },
      },
    };
    expect(crisisResourceFor(named, "closed-beta", tester)).toBe("112");
    expect(crisisResourceFor(named, "closed-beta", founderLevel)).toBeNull();
    expect(crisisResourceFor(plane, "us", tester)).toBe("988");
  });
});

/** Every sign-off, as in force today, for the ladder. */
function readEverySignoffNow() {
  return everySignoff;
}
