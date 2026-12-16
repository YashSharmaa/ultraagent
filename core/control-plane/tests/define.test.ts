import { describe, expect, it } from "vitest";
import {
  ControlPlaneInvalidError,
  defineControlPlane,
  validateControlPlane,
} from "@core/control-plane/define";
import { controlPlaneTree } from "@core/control-plane/overrides";
import type { ControlPlaneInput } from "@core/control-plane/types";
import {
  betaSubject,
  testPlane,
  testPlaneInput,
} from "@tests/helpers/control-plane";

function issuesAfter(edit: (input: ControlPlaneInput) => void) {
  const input = testPlaneInput();
  edit(input);
  const result = validateControlPlane(input);
  return result.ok ? [] : result.issues;
}

function market(input: ControlPlaneInput, id: string) {
  const found = input.markets[id];
  if (!found) throw new Error(`The test plane has no market ${id}.`);
  return found;
}

describe("defineControlPlane", () => {
  it("accepts a valid plane and fills defaults", () => {
    const plane = testPlane();
    expect(plane.markets.us?.devOnly).toBe(false);
    expect(plane.markets.us?.beta.allowlist).toEqual([]);
    expect(plane.attestations).toEqual({});
  });

  it("throws a typed error listing the path of what is wrong", () => {
    const input = testPlaneInput();
    market(input, "us").stack = "missing";
    expect(() => defineControlPlane(input)).toThrow(ControlPlaneInvalidError);
    expect(() => defineControlPlane(input)).toThrow(/markets\.us\.stack/u);
  });

  it("freezes the plane so a consumer cannot edit shared config in place", () => {
    const plane = testPlane();
    expect(Object.isFrozen(plane)).toBe(true);
    expect(Object.isFrozen(plane.markets.us?.channels)).toBe(true);
    expect(Reflect.set(plane.markets.us ?? {}, "status", "off")).toBe(false);
    expect(plane.markets.us?.status).toBe("live");
  });

  it("is idempotent, so re-validating a merged plane changes nothing", () => {
    const plane = testPlane();
    expect(validateControlPlane(controlPlaneTree(plane))).toEqual({
      ok: true,
      plane,
    });
  });

  // Each of these is a way a config mistake could quietly widen access.
  it.each<[string, (input: ControlPlaneInput) => void, RegExp]>([
    [
      "an unknown top-level key",
      (input) => {
        Reflect.set(input, "kill", true);
      },
      /Unrecognized key/u,
    ],
    [
      "a typo in a rule selector, which would otherwise match everything",
      (input) => {
        const when = {};
        Reflect.set(when, "chanel", "whatsapp");
        input.rules.push({ id: "typo", effect: "allow", when });
      },
      /Unrecognized key/u,
    ],
    [
      "an empty selector, which would match every action",
      (input) => {
        input.rules.push({ id: "all", effect: "allow", when: {} });
      },
      /at least one field/u,
    ],
    [
      "allowing UNKNOWN, which would defeat unknown means deny",
      (input) => {
        Reflect.set(market(input, "us").dataPolicy, "allowProcessingIn", [
          "UNKNOWN",
        ]);
      },
      /allowProcessingIn/u,
    ],
    [
      "a country in two markets, which would make routing ambiguous",
      (input) => {
        market(input, "au").countries = ["US"];
      },
      /US already belongs to market "us"/u,
    ],
    [
      "a dev market reachable from a phone number",
      (input) => {
        market(input, "dev").countries = ["IN"];
      },
      /cannot be reachable from a phone number/u,
    ],
    [
      "a real market with no countries",
      (input) => {
        market(input, "us").countries = [];
      },
      /needs at least one country/u,
    ],
    [
      "a rule naming a market that does not exist",
      (input) => {
        input.rules.push({
          id: "ghost",
          effect: "deny",
          when: { notMarket: ["atlantis"] },
        });
      },
      /names unknown market "atlantis"/u,
    ],
    [
      "a stack name that only exists on the prototype",
      (input) => {
        market(input, "us").stack = "constructor";
      },
      /Unknown stack "constructor"/u,
    ],
    [
      "a rule naming a market that only exists on the prototype",
      (input) => {
        input.rules.push({
          id: "ghost",
          effect: "deny",
          when: { market: "constructor" },
        });
      },
      /names unknown market "constructor"/u,
    ],
    [
      "duplicate rule ids",
      (input) => {
        input.rules.push(
          { id: "same", effect: "deny", when: { tool: "a" } },
          { id: "same", effect: "allow", when: { tool: "b" } }
        );
      },
      /Duplicate rule id/u,
    ],
    [
      "a phone number pasted into a beta allowlist",
      (input) => {
        market(input, "ca").beta = {
          allowlist: [betaSubject, "+14165550123"],
        };
      },
      /beta\.allowlist/u,
    ],
    [
      "a market LLM adapter with no route table",
      (input) => {
        market(input, "us").overrides = { llm: { adapters: ["other"] } };
      },
      /LLM adapter "other" has no complete "triage" route/u,
    ],
  ])("rejects %s", (_name, edit, expected) => {
    expect(issuesAfter(edit).join("\n")).toMatch(expected);
  });
});

describe("a market of places alone (CBA1, CBA2)", () => {
  /** The test plane with a closed beta's market of places alone, seating from nz. */
  function withHome(edit?: (input: ControlPlaneInput) => void) {
    return issuesAfter((input) => {
      input.regimes = {
        ...input.regimes,
        "local-law-unreviewed": { status: "in_force", blocking: [] },
      };
      input.markets.home = {
        ...market(input, "nz"),
        placesOnly: true,
        status: "waitlist",
        countries: [],
        regimes: ["local-law-unreviewed"],
        payments: { modes: ["handoff"], railsAt: [] },
        decline: { mode: "no_capture" },
        beta: { allowlist: [], inviteCap: 10, seatsFrom: ["nz"] },
      };
      edit?.(input);
    });
  }

  it("accepts one with no country", () => {
    expect(withHome()).toEqual([]);
  });

  it.each<[string, (input: ControlPlaneInput) => void, RegExp]>([
    [
      "a second one",
      (input) => {
        input.markets.zz = { ...market(input, "home") };
      },
      /at most one placesOnly/u,
    ],
    [
      "one with a country",
      (input) => {
        market(input, "home").countries = ["FJ"];
      },
      /names no country/u,
    ],
    [
      "one without local-law-unreviewed",
      (input) => {
        market(input, "home").regimes = ["test-regime"];
      },
      /carries local-law-unreviewed/u,
    ],
    [
      "one with a rail that moves money",
      (input) => {
        market(input, "home").payments = {
          modes: ["handoff"],
          railsAt: ["internal"],
        };
      },
      /never gets a rail/u,
    ],
    [
      "one without a cap",
      (input) => {
        market(input, "home").beta = { allowlist: [], seatsFrom: ["nz"] };
      },
      /cap of its own/u,
    ],
    [
      "one whose decline keeps a waitlist",
      (input) => {
        market(input, "home").decline = { mode: "waitlist" };
      },
      /no_capture/u,
    ],
    [
      "a list naming __default__",
      (input) => {
        market(input, "home").beta = {
          allowlist: [],
          inviteCap: 10,
          seatsFrom: ["__default__"],
        };
      },
      /not a market a number resolves to/u,
    ],
    [
      "a list naming a market that does not exist",
      (input) => {
        market(input, "home").beta = {
          allowlist: [],
          inviteCap: 10,
          seatsFrom: ["xx"],
        };
      },
      /not a market a number resolves to/u,
    ],
    [
      "seats on a market that is not one of places alone",
      (input) => {
        market(input, "nz").beta = {
          allowlist: [],
          seats: { [betaSubject]: "nz" },
        };
      },
      /Only a placesOnly market/u,
    ],
  ])("refuses %s", (_name, edit, expected) => {
    expect(withHome(edit).join("\n")).toMatch(expected);
  });
});
