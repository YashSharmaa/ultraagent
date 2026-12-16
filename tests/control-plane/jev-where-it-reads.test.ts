/**
 * Where Jev answers quick questions (decisions JE2 to JE4). TypeSafe's standard terms set no limit
 * on how long it keeps content, and its zero retention, which it offers to enterprise customers,
 * is not on its declaration as shipped. Against the real file and the real registry, with every
 * sign-off in force, each of the three markets sends its quick questions to Jev first at
 * `internal`, on the declared `open-retention` exception, with OpenAI Decisions behind it; above
 * `internal` policy keeps a person's words off Jev and Decisions answers alone. A deployment that
 * records an agreement on the declaration lifts that gate. The guard stays the OpenAI one: which
 * guard serves is the guard comparison's to decide (ruling L11a, JE5, JE6).
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { resolveChain, retentionGaps } from "@core/control-plane/chain";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { runDoctor } from "@core/control-plane/doctor";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const now = Date.parse("2026-11-27T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);

function worldAt(market: string, status: string): PolicyWorld {
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "db",
        entries: [{ path: `markets.${market}.status`, value: status }],
      },
    ],
  });
  expect(effective.rejected).toEqual([]);
  return {
    plane: effective.plane,
    policyVersion: policyVersionOf(effective.plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now,
    production: true,
    signoffs: everySignoff,
  };
}

const handlingOf = (id: string) =>
  adapterRegistry.find((definition) => definition.id === id)?.handling;

/** A founder at `internal`, a tester the founders accepted at `beta`, and anyone at `live`. */
const asked = { betaAllowlisted: true, internalSubject: true } as const;
const markets = ["in", "au", "us"] as const;
const cases = markets.flatMap((market) =>
  ["internal", "beta", "live"].map((status) => [market, status] as const)
);
const families = ["message", "picture", "safety", "judge"] as const;

describe("Jev answers quick questions where policy lets a person's words reach it", () => {
  it.each(markets)(
    "%s at internal: Jev first, on the open-retention exception, Decisions behind it",
    (market) => {
      const world = worldAt(market, "internal");
      for (const family of families) {
        const resolution = resolveChain(world, market, "llm", {
          ...asked,
          decideFamily: family,
        });
        expect(
          resolution.chain.map(({ adapter }) => adapter),
          `${family} chain`
        ).toEqual(["typesafe", "openai"]);
        expect(resolution.chain[0]?.decision.exceptions).toEqual([
          { id: "open-retention", adapter: "typesafe", covers: ["retention"] },
        ]);
      }
      expect(
        retentionGaps(world, market).map(({ adapter, standing }) => ({
          adapter,
          standing,
        }))
      ).toEqual([{ adapter: "typesafe", standing: "on_exception" }]);
    }
  );

  it.each(cases.filter(([, status]) => status !== "internal"))(
    "%s at %s: Jev is kept off a person's words, and Decisions answers",
    (market, status) => {
      const world = worldAt(market, status);
      expect(world.plane.markets[market]?.status).toBe(status);
      for (const family of families) {
        const resolution = resolveChain(world, market, "llm", {
          ...asked,
          decideFamily: family,
        });
        expect(
          resolution.chain.map(({ adapter }) => adapter),
          `${family} chain`
        ).toEqual(["openai"]);
        expect(
          resolution.denied.flatMap(({ adapter, decision }) =>
            decision.reasons.map(({ code }) => `${adapter}: ${code}`)
          )
        ).toContain("typesafe: policy.retention_open_ended");
      }
      expect(
        retentionGaps(world, market).map(({ adapter, standing }) => ({
          adapter,
          standing,
        }))
      ).toEqual([{ adapter: "typesafe", standing: "kept_off" }]);
    }
  );

  it.each(cases)(
    "%s at %s: a plain statement of age keeps its second reading on Decisions",
    (market, status) => {
      expect(
        resolveChain(worldAt(market, status), market, "llm", {
          ...asked,
          decideFamily: "second_reading",
        }).chain.map(({ adapter }) => adapter)
      ).toEqual(["openai"]);
    }
  );

  // Above `internal` the trap guard acts on the first reading on the message chain (RT4), which is
  // Decisions' wherever Jev is kept off, so the doctor has no unmeasured one-judgment reading to
  // refuse. Where a deployment lets Jev read there, `market.trap_guard_unevaluated` refuses the
  // market until its reading is measured (core/control-plane/tests/attack-evals.test.ts).
  it.each(cases)(
    "%s at %s: the trap guard reads no unmeasured one-judgment reading",
    (market, status) => {
      expect(
        runDoctor(worldAt(market, status), {
          rejected: [],
          shadowedEnvPaths: [],
        }).findings.filter(
          (finding) =>
            finding.code === "market.trap_guard_unevaluated" &&
            finding.market === market
        )
      ).toEqual([]);
    }
  );

  // The same vendor, model and endpoint: both declarations state one retention and name the same
  // use the master agreement keeps, so the gate and the page read one record either way (JE8).
  it("states one retention on both TypeSafe declarations, with the master agreement's use named", () => {
    const quick = handlingOf("typesafe");
    const guard = handlingOf("typesafe-jev");
    expect(quick?.retention).toEqual(guard?.retention);
    expect(quick?.retention.zdr.activeForUs).toBe(false);
    expect(quick?.retention.zdr.carveOuts).toHaveLength(1);
    for (const handling of [quick, guard]) {
      expect(handling?.namedExceptions.map(({ id }) => id)).toEqual([
        "open-retention",
      ]);
      expect(
        handling?.evidence.filter(({ sourceType }) => sourceType === "U")
      ).toEqual([]);
    }
  });

  it.each(cases)(
    "%s at %s: the guard is unchanged, the OpenAI one, and Jev's is listed nowhere",
    (market, status) => {
      const resolution = resolveChain(
        worldAt(market, status),
        market,
        "content-screen",
        asked
      );
      expect(resolution.chain.map(({ adapter }) => adapter)).toEqual([
        "openai-guard",
      ]);
      expect(
        [...resolution.chain, ...resolution.denied].map(
          ({ adapter }) => adapter
        )
      ).not.toContain("typesafe-jev");
    }
  );
});
