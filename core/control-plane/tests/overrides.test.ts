import { describe, expect, it } from "vitest";
import {
  buildEffectiveControlPlane,
  controlPlaneTree,
  getAtPath,
  overridePathIssue,
  parseEnvOverrides,
  setAtPath,
} from "@core/control-plane/overrides";
import type {
  OverrideEntry,
  OverrideLayer,
} from "@core/control-plane/overrides";
import type {
  ControlPlane,
  ControlPlaneInput,
  JsonValue,
} from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { testPlane } from "@tests/helpers/control-plane";

const file = testPlane();

function effective(layers: readonly OverrideLayer[]) {
  return buildEffectiveControlPlane({ file, layers, declarations: [] });
}

function db(...entries: OverrideLayer["entries"]): OverrideLayer {
  return { source: "db", entries };
}

function env(...entries: OverrideLayer["entries"]): OverrideLayer {
  return { source: "env", entries };
}

describe("effective control plane", () => {
  it("returns the file config when there are no overrides", () => {
    const result = effective([]);
    expect(result.plane).toBe(file);
    expect(result.applied).toEqual([]);
    expect(result.rejected).toEqual([]);
  });

  it("applies file, then env, then database", () => {
    const path = "markets.us.channels.telegram.enabled";
    const result = effective([
      env({ path, value: true }),
      db({ path, value: false }),
    ]);
    expect(result.plane.markets.us?.channels.telegram?.enabled).toBe(false);
    expect(result.applied.map((entry) => entry.source)).toEqual(["env", "db"]);
  });

  describe("an env kill holds whatever is stored", () => {
    it.each<[string, OverrideLayer["entries"][number]]>([
      [
        "a row on the same path",
        { path: "markets.us.channels.telegram.enabled", value: true },
      ],
      [
        "a row above it",
        { path: "markets.us.channels.telegram", value: { enabled: true } },
      ],
    ])("%s cannot undo it, and it is reported", (_name, row) => {
      const path = "markets.us.channels.telegram.enabled";
      const result = effective([env({ path, value: false }), db(row)]);
      expect(result.plane.markets.us?.channels.telegram?.enabled).toBe(false);
      expect(result.shadowedEnvPaths).toEqual([path]);
    });

    it("a whole market row cannot undo an env status of off", () => {
      const whole = controlPlaneTree(file);
      const usWhole = getAtPath(whole, "markets.us") ?? null;
      const result = effective([
        env({ path: "markets.us.status", value: "off" }),
        db({ path: "markets.us", value: usWhole }),
      ]);
      expect(result.plane.markets.us?.status).toBe("off");
      expect(result.shadowedEnvPaths).toEqual(["markets.us.status"]);
    });

    it("a row below an env path is reported too", () => {
      const result = effective([
        env({
          path: "markets.us.channels.telegram",
          value: { enabled: false },
        }),
        db({ path: "markets.us.channels.telegram.enabled", value: true }),
      ]);
      expect(result.plane.markets.us?.channels.telegram?.enabled).toBe(false);
      expect(result.shadowedEnvPaths).toHaveLength(1);
    });
  });

  // Finding 106 (cold audit, 2026-11-18): an env feature switch set false was no kill, so a row
  // set true undid it, against "an env kill holds whatever the database says" (decision G2).
  it("an env feature turned off holds against a row that turns it on", () => {
    const path = "markets.us.features.vision";
    const result = effective([
      env({ path, value: false }),
      db({ path, value: true }),
    ]);
    expect(result.plane.markets.us?.features.vision).toBe(false);
  });

  // Finding 107 (cold audit, 2026-11-18): the env kills were applied again onto the tree from
  // before the founders' overlay, so any env kill took the overlay away from an internal market.
  it("an env kill elsewhere keeps the founders' overlay, and the kill", () => {
    const internal = effective([
      db({ path: "markets.us.status", value: "internal" }),
    ]);
    expect(internal.plane.markets.us?.features.payments).toBe(true);
    const killed = effective([
      env({ path: "markets.au.channels.telegram.enabled", value: false }),
      db({ path: "markets.us.status", value: "internal" }),
    ]);
    expect(killed.plane.markets.us?.features.payments).toBe(true);
    expect(killed.plane.markets.au?.channels.telegram?.enabled).toBe(false);
  });

  it("an env feature kill on an internal market holds against the founders' overlay", () => {
    const result = effective([
      env({ path: "markets.us.features.payments", value: false }),
      db({ path: "markets.us.status", value: "internal" }),
    ]);
    expect(result.plane.markets.us?.features.payments).toBe(false);
  });

  it("a country's feature turned off is not turned back on in its states by the founders' overlay", () => {
    const withState = testPlane((input) => {
      const us = input.markets.us;
      if (!us) throw new Error("No market.");
      input.markets["us-ny"] = {
        ...us,
        status: "internal",
        subdivision: { of: "us", code: "US-NY", areaCodes: ["212"] },
      };
    });
    const result = buildEffectiveControlPlane({
      file: withState,
      layers: [db({ path: "markets.us.features.vision", value: false })],
      declarations: [],
    });
    expect(result.plane.markets["us-ny"]?.features.payments).toBe(true);
    expect(result.plane.markets["us-ny"]?.features.vision).toBe(true);
    const off = buildEffectiveControlPlane({
      file: withState,
      layers: [
        db(
          { path: "markets.us.features.payments", value: false },
          { path: "markets.us-ny.features.vision", value: false }
        ),
      ],
      declarations: [],
    });
    expect(off.plane.markets["us-ny"]?.features.payments).toBe(false);
  });

  // Finding 122 (cold audit, 2026-11-18): a row shortened `tracesDays` and the published
  // schedule followed, while spans and delivery rows still purge at a fixed 35 days.
  it("refuses a row that changes how long traces are kept, until the purge reads it", () => {
    const days = file.markets.us?.retention.tracesDays ?? 35;
    const result = effective([
      db({ path: "markets.us.retention.tracesDays", value: days - 7 }),
    ]);
    expect(result.rejected.flatMap((layer) => layer.paths)).toEqual([
      "markets.us.retention.tracesDays",
    ]);
    expect(result.plane.markets.us?.retention.tracesDays).toBe(days);
  });

  describe("a row that cannot apply does not cost the ones beside it", () => {
    const kill = { path: "markets.au.status", value: "off" };

    it("keeps a kill beside a row naming something a deploy removed", () => {
      const result = effective([
        db(kill, { path: "rules.renamed-by-a-deploy.enabled", value: false }),
      ]);
      expect(result.plane.markets.au?.status).toBe("off");
      expect(result.applied.map((entry) => entry.path)).toEqual([kill.path]);
      expect(result.rejected[0]?.paths).toEqual([
        "rules.renamed-by-a-deploy.enabled",
      ]);
    });

    it("keeps a valid env kill beside a typo in the same emergency", () => {
      const result = effective([
        env(kill, { path: "markets.typo.status", value: "off" }),
      ]);
      expect(result.plane.markets.au?.status).toBe("off");
      expect(result.rejected[0]?.source).toBe("env");
    });

    it("applies entries that only work together, in either order", () => {
      const au = { path: "markets.au.countries", value: ["NZ"] };
      const nz = { path: "markets.nz.countries", value: ["AU"] };
      const result = effective([env(au, nz)]);
      expect(result.rejected).toEqual([]);
      expect(result.plane.markets.au?.countries).toEqual(["NZ"]);
      expect(result.plane.markets.nz?.countries).toEqual(["AU"]);
    });
  });

  describe("a database row cannot loosen what the file promises", () => {
    it.each<[string, OverrideLayer["entries"][number]]>([
      [
        "where data may rest",
        {
          path: "markets.us.dataPolicy.allowAtRestIn",
          value: ["US", "GLOBAL"],
        },
      ],
      [
        "the no-training promise",
        { path: "markets.us.dataPolicy.requireNoTraining", value: false },
      ],
      ["all the rules", { path: "rules", value: [] }],
      [
        "what a deny rule does",
        { path: "rules.keep-out.effect", value: "allow" },
      ],
      [
        "a deny rule's switch",
        { path: "rules.keep-out.enabled", value: false },
      ],
      [
        "who a market reaches",
        { path: "markets.us.countries", value: ["US", "SG"] },
      ],
      [
        "a dev market going public",
        { path: "markets.dev.devOnly", value: false },
      ],
    ])("%s", (_name, row) => {
      const plane = testPlane((input) => {
        input.rules = [{ id: "keep-out", when: { tool: "x" }, effect: "deny" }];
      });
      const result = buildEffectiveControlPlane({
        file: plane,
        declarations: [],
        layers: [db(row)],
      });
      expect(result.applied).toEqual([]);
      expect(result.rejected[0]?.issues.join(" ")).toMatch(
        /reviewed deploy|not valid|Invalid|countr/iu
      );
      expect(result.plane).toBe(plane);
    });

    it("can still tighten, because a kill should never wait for a deploy", () => {
      const result = effective([
        db(
          { path: "markets.us.dataPolicy.requireZdrFor", value: ["llm"] },
          { path: "markets.us.dataPolicy.allowAtRestIn", value: [] }
        ),
      ]);
      expect(result.rejected).toEqual([]);
      expect(result.plane.markets.us?.dataPolicy.requireZdrFor).toEqual([
        "llm",
      ]);
    });

    it("lets an env entry do it, and tells the doctor", () => {
      const result = effective([
        env({ path: "markets.us.dataPolicy.requireNoTraining", value: false }),
      ]);
      expect(result.plane.markets.us?.dataPolicy.requireNoTraining).toBe(false);
      expect(result.loosenedByEnv).toEqual([
        "markets.us.dataPolicy.requireNoTraining",
      ]);
    });
  });

  it("refuses a position on a list of things with ids", () => {
    const plane = testPlane((input) => {
      input.rules = [
        { id: "first", when: { tool: "a" }, effect: "allow" },
        { id: "second", when: { tool: "b" }, effect: "allow" },
      ];
    });
    const result = buildEffectiveControlPlane({
      file: plane,
      declarations: [],
      layers: [db({ path: "rules.1.enabled", value: false })],
    });
    expect(result.applied).toEqual([]);
    expect(result.plane.rules.map((rule) => rule.enabled)).toEqual([
      true,
      true,
    ]);
    // A plain list has no better name for an item than where it sits.
    expect(getAtPath(controlPlaneTree(plane), "markets.us.countries.0")).toBe(
      "US"
    );
  });

  it("toggles one nested value without a code change", () => {
    const result = effective([
      db({ path: "markets.au.channels.telegram.enabled", value: false }),
    ]);
    expect(result.plane.markets.au?.channels.telegram?.enabled).toBe(false);
    expect(result.plane.markets.us?.channels.telegram?.enabled).toBe(true);
  });

  it("can address a rule by its id", () => {
    const plane = testPlane((input) => {
      input.rules = [
        { id: "first", when: { tool: "a" }, effect: "allow" },
        { id: "second", when: { tool: "b" }, effect: "allow" },
      ];
    });
    const result = buildEffectiveControlPlane({
      file: plane,
      declarations: [],
      layers: [db({ path: "rules.second.enabled", value: false })],
    });
    expect(result.rejected).toEqual([]);
    expect(result.plane.rules.map((rule) => rule.enabled)).toEqual([
      true,
      false,
    ]);
  });

  it("changes the policy version when and only when the plane changes", () => {
    const base = effective([]);
    const changed = effective([
      db({ path: "markets.us.status", value: "off" }),
    ]);
    expect(changed.version).not.toBe(base.version);
    expect(effective([]).version).toBe(base.version);
  });

  it("makes the version independent of key order", () => {
    const reordered = testPlane((input) => {
      input.markets = Object.fromEntries(
        Object.entries(input.markets).toReversed()
      );
    });
    expect(policyVersionOf(reordered, [])).toBe(policyVersionOf(file, []));
  });

  it("freezes what it returns, so no consumer edits shared config", () => {
    const result = effective([db({ path: "markets.us.status", value: "off" })]);
    expect(Object.isFrozen(result.plane.markets.us)).toBe(true);
  });

  describe("refuses an invalid entry and keeps the ones beside it", () => {
    it.each<[string, OverrideLayer["entries"][number]]>([
      ["a bad status", { path: "markets.us.status", value: "maybe" }],
      [
        "a typo in a key",
        { path: "markets.us.channels.telegram.enabld", value: false },
      ],
      [
        "an unknown channel",
        { path: "markets.us.channels.fax.enabled", value: true },
      ],
      ["an unknown market", { path: "markets.fr.status", value: "live" }],
      [
        "a wrong type",
        { path: "markets.us.channels.telegram.enabled", value: "no" },
      ],
      ["a missing stack", { path: "markets.us.stack", value: "nope" }],
      [
        "allowing UNKNOWN",
        { path: "markets.us.dataPolicy.allowProcessingIn", value: ["UNKNOWN"] },
      ],
      [
        "a cross-check failure",
        { path: "markets.au.countries", value: ["US"] },
      ],
    ])("%s", (_name, bad) => {
      const good = { path: "markets.au.status", value: "off" };
      const result = effective([db(good, bad)]);
      expect(result.rejected).toHaveLength(1);
      expect(result.rejected[0]?.source).toBe("db");
      expect(result.rejected[0]?.paths).toEqual([bad.path]);
      expect(result.applied.map((entry) => entry.path)).toEqual([good.path]);
      expect(result.plane.markets.au?.status).toBe("off");
    });

    it("keeps a valid env layer when the database layer is rejected", () => {
      const result = effective([
        env({ path: "markets.us.status", value: "off" }),
        db({ path: "markets.us.status", value: "nope" }),
      ]);
      expect(result.plane.markets.us?.status).toBe("off");
      expect(result.rejected.map((layer) => layer.source)).toEqual(["db"]);
    });

    it("keeps a valid database layer when the env layer is rejected", () => {
      const result = effective([
        parseEnvOverrides("{not json"),
        db({ path: "markets.us.status", value: "off" }),
      ]);
      expect(result.plane.markets.us?.status).toBe("off");
      expect(result.rejected.map((layer) => layer.source)).toEqual(["env"]);
    });

    it("rejects what a registry check refuses", () => {
      const result = buildEffectiveControlPlane({
        file,
        declarations: [],
        layers: [db({ path: "adapters.kernal.enabled", value: false })],
        extraIssues: (plane) =>
          Object.keys(plane.adapters).map((id) => `unknown adapter ${id}`),
      });
      expect(result.rejected[0]?.issues).toEqual([
        '"adapters.kernal.enabled": unknown adapter kernal',
      ]);
      expect(result.plane).toBe(file);
    });
  });

  it("does not let an old problem elsewhere block an emergency kill", () => {
    const result = buildEffectiveControlPlane({
      file,
      declarations: [],
      layers: [env({ path: "markets.us.status", value: "off" })],
      extraIssues: () => ["an unrelated typo the file already had"],
    });
    expect(result.rejected).toEqual([]);
    expect(result.plane.markets.us?.status).toBe("off");
  });

  // Exploit: a stored row claiming the data moved, when it did not.
  it("refuses to let a database row restate where this cell stores data", () => {
    for (const path of ["cell", "cell.atRest", "cell.metadata"]) {
      const result = effective([db({ path, value: "EU" })]);
      expect(result.rejected[0]?.issues.join()).toContain(
        "describes the deployment"
      );
    }
  });

  it("lets a deployment state its own cell through its env", () => {
    const result = effective([env({ path: "cell.atRest", value: "AU" })]);
    expect(result.plane.cell.atRest).toBe("AU");
  });
});

describe("override paths", () => {
  // Exploit first: prototype pollution through a config path.
  it.each([
    "__proto__.polluted",
    "markets.__proto__.polluted",
    "constructor.prototype.polluted",
  ])("refuses %s and pollutes nothing", (path) => {
    expect(overridePathIssue(path)).toContain("forbidden segment");
    const result = effective([db({ path, value: true })]);
    expect(result.rejected).toHaveLength(1);
    expect(
      Object.getOwnPropertyDescriptor(Object.prototype, "polluted")
    ).toBeUndefined();
  });

  it("reads and writes own keys only, never the prototype", () => {
    expect(getAtPath({ a: {} }, "a.toString")).toBeUndefined();
    expect(setAtPath({ a: {} }, "a.toString.b", 1)).toEqual({
      a: { toString: { b: 1 } },
    });
  });

  it.each(["", ".", "a..b", "a.", "a b", "a/b"])(
    "refuses malformed %j",
    (path) => {
      expect(overridePathIssue(path)).toBeDefined();
    }
  );

  it("sets nested values and builds what is missing, leaving the input alone", () => {
    const tree = { a: { b: 1 } };
    expect(setAtPath(tree, "a.c.d", 2)).toEqual({ a: { b: 1, c: { d: 2 } } });
    expect(tree).toEqual({ a: { b: 1 } });
  });

  it("refuses to descend into a value or a missing list item", () => {
    expect(() => setAtPath({ a: 1 }, "a.b", 2)).toThrow(/not a table/u);
    expect(() => setAtPath({ a: [] }, "a.missing.b", 2)).toThrow(
      /matches nothing/u
    );
  });

  it("reads a path back, through lists by id or position", () => {
    const tree = controlPlaneTree(testPlane());
    expect(getAtPath(tree, "markets.us.status")).toBe("live");
    expect(getAtPath(tree, "markets.us.nope")).toBeUndefined();
    expect(
      getAtPath({ rules: [{ id: "x", effect: "deny" }] }, "rules.x.effect")
    ).toBe("deny");
    expect(getAtPath({ list: ["a", "b"] }, "list.1")).toBe("b");
  });
});

describe("CONTROL_PLANE_OVERRIDES", () => {
  it("reads a JSON object of path to value", () => {
    expect(
      parseEnvOverrides('{"markets.au.status":"off","a.b":[1]}').entries
    ).toEqual([
      { path: "markets.au.status", value: "off" },
      { path: "a.b", value: [1] },
    ]);
  });

  it("leaves the prompt registry's kills to the registry, so none is refused as a config path", () => {
    expect(
      parseEnvOverrides(
        '{"markets.au.status":"off","registry.question/signs-as-them":"seed","registry.*":"seed"}'
      ).entries
    ).toEqual([{ path: "markets.au.status", value: "off" }]);
  });

  it("is empty when unset or blank", () => {
    expect(parseEnvOverrides(undefined).entries).toEqual([]);
    expect(parseEnvOverrides("  ").entries).toEqual([]);
  });

  it.each(["{not json", "[1,2]", '"text"', "12"])(
    "calls %j unreadable",
    (raw) => {
      const layer = parseEnvOverrides(raw);
      expect(layer.unreadable).toContain("CONTROL_PLANE_OVERRIDES");
      expect(effective([layer]).rejected).toHaveLength(1);
    }
  );

  it("applies a real emergency kill with no database", () => {
    const result = effective([
      parseEnvOverrides('{"markets.us.status":"off"}'),
    ]);
    expect(result.plane.markets.us?.status).toBe("off");
  });
});

function planeWith(edit?: (input: ControlPlaneInput) => void) {
  return testPlane((input) => {
    const { main } = input.stacks;
    if (main) {
      input.stacks.other = {
        ...main,
        llm: { adapters: ["llm-b"], routes: main.llm.routes },
      };
    }
    edit?.(input);
  });
}

function applyRow(plane: ControlPlane, path: string, value: JsonValue) {
  return buildEffectiveControlPlane({
    file: plane,
    layers: [db({ path, value })],
    declarations: [],
  });
}

describe("a database row moving a market to another model", () => {
  const reply = "markets.us.overrides.llm.routes.llm-a.reply.model";

  it("is refused for a model no route eval has passed on", () => {
    const { plane, rejected } = applyRow(planeWith(), reply, "new-model");
    expect(rejected[0]?.issues.join("\n")).toContain(
      'model "new-model" on route "reply" of "llm-a" has no route eval passed'
    );
    expect(
      plane.markets.us?.overrides.llm?.routes?.["llm-a"]?.reply?.model
    ).toBeUndefined();
  });

  it("is refused for a stack whose adapter nobody has evaluated", () => {
    const { plane, rejected } = applyRow(
      planeWith((input) => {
        const { main } = input.stacks;
        if (main) main.llm.adapters = ["llm-a"];
        input.routeEvals = (input.routeEvals ?? []).filter(
          (record) => record.adapter !== "llm-b"
        );
      }),
      "markets.us.stack",
      "other"
    );
    expect(rejected[0]?.issues.join("\n")).toContain('of "llm-b"');
    expect(plane.markets.us?.stack).toBe("main");
  });

  it("is refused when the newest run on that model failed", () => {
    const { rejected } = applyRow(
      planeWith((input) => {
        input.routeEvals = [
          ...(input.routeEvals ?? []),
          {
            adapter: "llm-a",
            route: "reply",
            model: "new-model",
            at: "2026-11-04",
            passed: 1,
            total: 3,
          },
        ];
      }),
      reply,
      "new-model"
    );
    expect(rejected).toHaveLength(1);
  });

  it("applies when that model passed", () => {
    const { plane, rejected } = applyRow(
      planeWith((input) => {
        input.routeEvals = [
          ...(input.routeEvals ?? []),
          {
            adapter: "llm-a",
            route: "reply",
            model: "new-model",
            at: "2026-11-04",
            passed: 3,
            total: 3,
          },
        ];
      }),
      reply,
      "new-model"
    );
    expect(rejected).toEqual([]);
    expect(
      plane.markets.us?.overrides.llm?.routes?.["llm-a"]?.reply?.model
    ).toBe("new-model");
  });

  it("cannot write its own pass", () => {
    const { rejected } = applyRow(planeWith(), "routeEvals", [
      {
        adapter: "llm-a",
        route: "reply",
        model: "new-model",
        at: "2026-11-04",
        passed: 1,
        total: 1,
      },
    ]);
    expect(rejected[0]?.issues.join("\n")).toContain("routeEvals loosens");
  });

  it("never holds up a kill, even on a market with nothing evaluated", () => {
    const { plane, rejected } = applyRow(
      planeWith((input) => {
        input.routeEvals = [];
      }),
      "markets.us.adapters.llm-a",
      { enabled: false }
    );
    expect(rejected).toEqual([]);
    expect(plane.markets.us?.adapters["llm-a"]?.enabled).toBe(false);
  });

  it("goes by what the env layer did too, naming it for the doctor", () => {
    const { plane, loosenedByEnv } = buildEffectiveControlPlane({
      file: planeWith(),
      layers: [env({ path: reply, value: "new-model" })],
      declarations: [],
    });
    expect(
      plane.markets.us?.overrides.llm?.routes?.["llm-a"]?.reply?.model
    ).toBe("new-model");
    expect(loosenedByEnv.join("\n")).toContain('model "new-model"');
  });
});

function underEnv(
  entries: Readonly<Record<string, string | boolean | readonly string[]>>,
  row: OverrideEntry
) {
  return buildEffectiveControlPlane({
    file: testPlane(),
    declarations: [],
    layers: [
      parseEnvOverrides(JSON.stringify(entries)),
      { source: "db", entries: [row] },
    ],
  });
}

describe("a stored kill beside an env entry that loosens something", () => {
  const widened = {
    "markets.us.dataPolicy.allowAtRestIn": ["US", "GLOBAL"],
  };

  it("still applies: a row is judged on what it changes, and not on what the env did", () => {
    const built = underEnv(widened, {
      path: "adapters.test-adapter.enabled",
      value: false,
    });
    expect(built.rejected).toEqual([]);
    expect(built.plane.adapters["test-adapter"]?.enabled).toBe(false);
    expect(built.plane.markets.us?.dataPolicy.allowAtRestIn).toEqual([
      "US",
      "GLOBAL",
    ]);
    expect(built.loosenedByEnv).toContain(
      "markets.us.dataPolicy.allowAtRestIn"
    );
  });

  it("still applies when the env moved a market's status too", () => {
    const built = underEnv(
      { ...widened, "markets.us.status": "internal" },
      { path: "markets.us.channels.telegram.enabled", value: false }
    );
    expect(built.rejected).toEqual([]);
    expect(built.plane.markets.us?.channels.telegram?.enabled).toBe(false);
  });

  it("does not let a row loosen on its own, env or no env", () => {
    const built = underEnv(widened, {
      path: "markets.us.dataPolicy.allowAtRestIn",
      value: ["US", "GLOBAL", "EU"],
    });
    expect(built.rejected).toMatchObject([{ source: "db" }]);
    expect(built.plane.markets.us?.dataPolicy.allowAtRestIn).toEqual([
      "US",
      "GLOBAL",
    ]);
  });

  it("does not let a row loosen what an env entry tightened", () => {
    const built = underEnv(
      { "markets.us.dataPolicy.allowAtRestIn": [] },
      { path: "markets.us.dataPolicy.allowAtRestIn", value: ["US"] }
    );
    expect(built.rejected).toMatchObject([{ source: "db" }]);
    expect(built.plane.markets.us?.dataPolicy.allowAtRestIn).toEqual([]);
  });

  it("lets a row repeat what the env already set, because that changes nothing", () => {
    const built = underEnv(widened, {
      path: "markets.us.dataPolicy.allowAtRestIn",
      value: ["US", "GLOBAL"],
    });
    expect(built.rejected).toEqual([]);
  });
});
