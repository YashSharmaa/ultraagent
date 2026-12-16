/**
 * Where the Jev guard may read (ruling L11a, decision LJ3). TypeSafe's standard terms set no limit
 * on how long it keeps content, and it offers zero retention to enterprise customers. As shipped,
 * its declaration has no agreement on record, so a person's words reach Jev only from a market at
 * status `internal`, on the declared `open-retention` exception; above `internal` it is kept off,
 * and the next guard on the chain answers. A deployment that has the agreement in writing sets
 * `activeForUs` to true, records its reference in `contractRef` and drops the exception, and the
 * second block proves the gate then lets Jev read at every status. The gate itself (LL4: a
 * content-screen call carries words) is the same either way. Which guard serves is not this file's
 * to say: no stack lists Jev's (L11a, JE5).
 */
import { describe, expect, it } from "vitest";
import { resolveChain } from "@core/control-plane/chain";
import type { DataHandlingInput, DataPolicy } from "@core/control-plane/types";
import {
  permissivePolicy,
  testAdapter,
  testAdapters,
  testPlane,
  testWorld,
} from "@tests/helpers/control-plane";
import { typesafeJevGuardDefinition } from "../definition";

const { retention, namedExceptions, evidence } =
  typesafeJevGuardDefinition.handling;

/** The declaration as a deployment with a zero-retention agreement in writing would set it. */
const withAnAgreement = {
  retention: {
    ...retention,
    zdr: {
      ...retention.zdr,
      activeForUs: true,
      contractRef: "The deployment's own agreement, by its reference",
    },
  },
  namedExceptions: [],
} satisfies Partial<DataHandlingInput>;

function world(
  declared: Partial<DataHandlingInput> = {
    retention,
    namedExceptions: [...namedExceptions],
  }
) {
  const plane = testPlane((input) => {
    const { main } = input.stacks;
    if (main) main["content-screen"] = ["typesafe-jev", "other-guard"];
    const policy: DataPolicy = {
      ...permissivePolicy,
      namedExceptions: [...permissivePolicy.namedExceptions, "open-retention"],
    };
    for (const market of Object.values(input.markets)) {
      market.dataPolicy = policy;
    }
    const { us } = input.markets;
    if (us) {
      input.markets.in = {
        ...us,
        status: "internal",
        countries: ["IN"],
        dataPolicy: policy,
      };
    }
  });
  return testWorld(plane, [
    ...testAdapters,
    testAdapter("typesafe-jev", "content-screen", declared),
    testAdapter("other-guard", "content-screen"),
  ]);
}

const asked = { betaAllowlisted: true, internalSubject: true };

describe("the Jev guard, as shipped, with no zero-retention agreement on record", () => {
  it("states zero retention as offered and not active, names what the master agreement allows, and declares the open-retention exception", () => {
    expect(retention.defaultContentDays).toBe("no-fixed-limit");
    expect(retention.zdr.available).toBe(true);
    expect(retention.zdr.activeForUs).toBe(false);
    expect(retention.zdr.contractRef).toBeUndefined();
    expect(retention.zdr.carveOuts).toEqual([
      "customer data its master agreement lets it use in perpetuity for telemetry, abuse monitoring and legal compliance",
    ]);
    const agreement = evidence.find(
      ({ url }) => url === "https://typesafe.ai/legal/mca"
    );
    expect(agreement?.claim).toContain(
      "in perpetuity for telemetry, abuse monitoring and legal compliance"
    );
    // Every piece of evidence is the vendor's own published page: none rests on anyone's word.
    expect(evidence.map(({ sourceType }) => sourceType)).not.toContain("U");
    expect(namedExceptions.map(({ id }) => id)).toEqual(["open-retention"]);
  });

  it.each(["us", "ca"])(
    "is kept off a person's words in a market above internal (%s), and the other guard answers",
    (market) => {
      const resolution = resolveChain(world(), market, "content-screen", asked);
      expect(resolution.chain.map(({ adapter }) => adapter)).toEqual([
        "other-guard",
      ]);
      expect(resolution.denied[0]?.decision.reasons[0]?.code).toBe(
        "policy.retention_open_ended"
      );
    }
  );

  it("reads at internal, on the exception, and that is on the record", () => {
    const resolution = resolveChain(world(), "in", "content-screen", asked);
    expect(resolution.chain.map(({ adapter }) => adapter)).toEqual([
      "typesafe-jev",
      "other-guard",
    ]);
    expect(resolution.chain[0]?.decision.exceptions).toEqual([
      { id: "open-retention", adapter: "typesafe-jev", covers: ["retention"] },
    ]);
  });
});

describe("the gate, for a deployment that records a zero-retention agreement", () => {
  it.each(["us", "ca", "in"])(
    "reads in a market at any status (%s: live, beta, internal), first, on no exception",
    (market) => {
      const resolution = resolveChain(
        world(withAnAgreement),
        market,
        "content-screen",
        asked
      );
      expect(resolution.chain.map(({ adapter }) => adapter)).toEqual([
        "typesafe-jev",
        "other-guard",
      ]);
      expect(resolution.chain[0]?.decision.exceptions).toEqual([]);
      expect(resolution.denied).toEqual([]);
    }
  );
});
