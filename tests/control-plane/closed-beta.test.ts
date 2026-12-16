/**
 * The closed beta (the founders, 2026-11-24, FD2 and their answers; decisions CBT1 to CBT6),
 * against the real config and declarations: a tester the founders accept stands at `internal` with
 * them, so they get the same features and tools as a founder there, a switch added later included,
 * with FD1's exceptions still off for both; the guards hold for them and they have a day's spend of
 * their own; and a vendor that a data rule keeps at `internal` serves them there and nobody at beta.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { decideReservation } from "@core/orchestration/limits";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { closedBeta } from "@config/settings";
import { guardOn } from "@core/abuse/feature";
import { decide, decideMarketStatus } from "@core/control-plane/decide";
import type { PolicyAction, PolicyWorld } from "@core/control-plane/decide";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { foundersOnly } from "@core/control-plane/everything";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { subjectHash } from "@shared/identity/subject-hash";
import { everySignoff, readEverySignoff } from "@tests/helpers/compliance";

const now = Date.parse("2026-11-24T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);
const markets = ["au", "in"] as const;

function planeOf(
  entries: Readonly<Record<string, JsonValue>>,
  file: ControlPlane = controlPlane
) {
  const effective = buildEffectiveControlPlane({
    file,
    declarations,
    layers: [
      {
        source: "db",
        entries: Object.entries(entries).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
  expect(effective.rejected).toEqual([]);
  return effective.plane;
}

const statusIs = (status: string) =>
  Object.fromEntries(markets.map((id) => [`markets.${id}.status`, status]));
const internal = planeOf(statusIs("internal"));
const beta = planeOf(statusIs("beta"));

function worldOf(plane: ControlPlane): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now,
    production: true,
    signoffs: everySignoff,
  };
}

/** A founder is on INTERNAL_SUBJECTS; a tester the founders accepted is on the allowlist. */
const founder = { internalSubject: true } as const;
const tester = { betaAllowlisted: true } as const;

/** What the gate says to one tool's call, every step's codes, for this person. */
function verdict(
  plane: ControlPlane,
  market: string,
  tool: string,
  who: Pick<PolicyAction, "internalSubject" | "betaAllowlisted">
) {
  const entry = plane.tools[tool];
  if (!entry) throw new Error(`No ${tool} in the tools table.`);
  const decision = decide(worldOf(plane), {
    market,
    tool,
    effectClass: entry.effectClass,
    port: entry.port,
    features: entry.feature ? [entry.feature] : undefined,
    ...who,
  });
  return {
    outcome: decision.outcome,
    codes: decision.reasons.map((reason) => reason.code),
  };
}

describe("a tester stands where the founders stand (FD2, CBT1)", () => {
  it.each(markets)(
    "lets a founder and a tester in at internal in %s, and nobody else",
    (market) => {
      const codes = (
        who: Pick<PolicyAction, "internalSubject" | "betaAllowlisted">
      ) =>
        decideMarketStatus(worldOf(internal), { market, ...who }).map(
          (reason) => reason.code
        );
      expect(codes(founder)).toEqual([]);
      expect(codes(tester)).toEqual([]);
      expect(codes({})).toEqual(["market.internal"]);
    }
  );

  it.each(markets)(
    "gives a tester in %s every tool a founder has, step for step",
    (market) => {
      const differ = Object.keys(internal.tools).flatMap((tool) => {
        const theirs = verdict(internal, market, tool, founder);
        const ours = verdict(internal, market, tool, tester);
        return JSON.stringify(theirs) === JSON.stringify(ours)
          ? []
          : [{ tool, founder: theirs, tester: ours }];
      });
      expect(differ).toEqual([]);
    },
    // Walks every tool twice per market: 35 to 55 s on this machine under a
    // gate's load, so 30 s failed on main too (V338-1). The assertion is unchanged.
    120_000
  );

  it("reaches a switch added after a tester was let in, the day it reaches the founders", () => {
    const file = structuredClone(controlPlane);
    for (const id of markets) {
      const entry = file.markets[id];
      if (entry) Object.assign(entry.features, { aSwitchAddedLater: false });
    }
    const later = planeOf(statusIs("internal"), file);
    for (const id of markets) {
      expect(later.markets[id]?.features.aSwitchAddedLater).toBe(true);
      const asked = (
        who: Pick<PolicyAction, "internalSubject" | "betaAllowlisted">
      ) =>
        decide(worldOf(later), {
          market: id,
          features: ["aSwitchAddedLater"],
          ...who,
        }).outcome;
      expect(asked(tester)).toBe(asked(founder));
      expect(asked(tester)).not.toBe("deny");
    }
  });
});

describe("what neither the founders nor the testers get (FD1's exceptions)", () => {
  it.each(markets)(
    "keeps real money and stored cards off at internal in %s",
    (market) => {
      const features = internal.markets[market]?.features ?? {};
      for (const name of [
        "paymentRails",
        "bookingFromBalance",
        "storedCards",
      ]) {
        expect([name, features[name]]).toEqual([name, false]);
      }
      expect(internal.markets[market]?.payments.railsAt).toEqual([]);
    }
  );

  // The money last mile opens the person's own app or hands them a copy, and needs no key: it
  // reaches the founders and the testers beside them at `internal` (EON3).
  it.each(markets)(
    "turns the money last mile on at internal in %s (EON3)",
    (market) => {
      expect(internal.markets[market]?.features.moneyLastMile).toBe(true);
    }
  );
});

describe("what still differs for a tester (the founders' answer (b), CBT2)", () => {
  it.each(markets)(
    "keeps the rate limit and the abuse guard on for a tester in %s, and off for a founder",
    (market) => {
      for (const flag of ["rateLimit", "abuseGuard"] as const) {
        expect(guardOn(internal.markets[market], flag, false)).toBe(true);
        expect(guardOn(internal.markets[market], flag, true)).toBe(false);
      }
    }
  );

  it("relaxes a protection at internal for a founder alone", () => {
    expect(foundersOnly("internal", true)).toBe(true);
    expect(foundersOnly("internal", false)).toBe(false);
    expect(foundersOnly("beta", true)).toBe(false);
    expect(foundersOnly(undefined, true)).toBe(false);
  });

  it("gives a tester a day of their own, $3, and the founders keep theirs", async () => {
    const founderHash = subjectHash("telegram", "1001");
    const testerHash = subjectHash("telegram", "2002");
    const spentToday = { micros: 0 };
    const composition = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      now: () => now,
      readSignoffs: readEverySignoff,
      readDbOverrides: () =>
        Promise.resolve([
          { path: "markets.au.status", value: "internal" },
          { path: "markets.au.beta.allowlist", value: [testerHash] },
        ]),
      readEnv: (name) =>
        name === "INTERNAL_SUBJECTS" ? "telegram:1001" : undefined,
      readSpend: () =>
        Promise.resolve({ knownMicros: spentToday.micros, unknownCalls: 0 }),
    });
    await composition.source.effective();
    expect(closedBeta.testerDailyCeilingMicros).toBe(3_000_000);
    // $2.50 is inside a tester's $3.
    spentToday.micros = 2_500_000;
    expect(await composition.meter.spendState("au", testerHash)).not.toBe(
      "ceiling"
    );
    // $5 is over a tester's $3 and under a founder's $30.
    spentToday.micros = 5_000_000;
    const other = subjectHash("telegram", "3003");
    expect(await composition.meter.spendState("au", other)).toBe("ceiling");
    expect(await composition.meter.spendState("au", founderHash)).toBe("ok");
  });

  it("reserves a tester's job against their own $3, as the meter holds them, never the founders' day (PRG212)", async () => {
    const founderHash = subjectHash("telegram", "1001");
    const testerHash = subjectHash("telegram", "2002");
    const composition = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      now: () => now,
      readSignoffs: readEverySignoff,
      readDbOverrides: () =>
        Promise.resolve([
          { path: "markets.au.status", value: "internal" },
          { path: "markets.au.beta.allowlist", value: [testerHash] },
        ]),
      readEnv: (name) =>
        name === "INTERNAL_SUBJECTS" ? "telegram:1001" : undefined,
      readSpend: () => Promise.resolve({ knownMicros: 0, unknownCalls: 0 }),
    });
    const { plane } = await composition.source.effective();
    const marketDay = plane.markets.au?.spend?.ceilingMicros ?? 0;
    // The founders' day is above a tester's: the figure a job was reserved against before.
    expect(marketDay).toBeGreaterThan(closedBeta.testerDailyCeilingMicros);
    // A job, a routine's run, a hand-back or a second look reserves against what the meter holds
    // that person to: a tester's $3, and the founders' own day.
    expect(composition.spendFor("au", testerHash)?.ceilingMicros).toBe(
      closedBeta.testerDailyCeilingMicros
    );
    expect(composition.spendFor("au", founderHash)?.ceilingMicros).toBe(
      marketDay
    );
    // Granted what the meter would let a tester spend, and refused past it, as the meter refuses.
    const reserved = decideReservation({
      askedMicros: 10_000_000,
      ceiling: composition.spendFor("au", testerHash),
      spent: { knownMicros: 0, unknownCalls: 0 },
      spokenForMicros: 0,
      limits: { chatHeadroom: 0.1, minBudgetMicros: 50_000 },
    });
    expect(reserved).toMatchObject({ outcome: "granted" });
    expect(
      reserved.outcome === "granted" ? reserved.budgetMicros : 0
    ).toBeLessThanOrEqual(closedBeta.testerDailyCeilingMicros);
  });
});

describe("a vendor a data rule keeps at internal (the founders' answers (c), (d))", () => {
  /** Every adapter the gate lets a tester use for a person's words, on the message chain. */
  const servedTo = (
    plane: ControlPlane,
    market: string,
    who: Pick<PolicyAction, "internalSubject" | "betaAllowlisted">
  ) =>
    adapterRegistry
      .filter((definition) => definition.port === "llm")
      .filter(
        (definition) =>
          decide(worldOf(plane), {
            market,
            port: "llm",
            adapter: definition.id,
            decideFamily: "message",
            ...who,
          }).outcome !== "deny"
      )
      .map((definition) => definition.id)
      .toSorted();

  it.each(markets)(
    "serves a tester in %s exactly what it serves a founder at internal",
    (market) => {
      expect(servedTo(internal, market, tester)).toEqual(
        servedTo(internal, market, founder)
      );
    }
  );

  it.each(markets)(
    "serves nobody at beta in %s what only internal may use",
    (market) => {
      const atInternal = servedTo(internal, market, founder);
      const atBeta = servedTo(beta, market, tester);
      // An open-retention vendor serves at internal alone until zero retention is on its
      // declaration (LJ3, LL4), so beta's list is the same or shorter, never longer.
      expect(atBeta.every((id) => atInternal.includes(id))).toBe(true);
    }
  );
});
