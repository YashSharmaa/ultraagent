import { describe, expect, it } from "vitest";
import {
  AdapterNotBuiltError,
  assertRequiredParams,
  defineAdapter,
  plannedAdapter,
  RequiredParamMissingError,
  withRequiredParams,
} from "@core/ports/common";
import { logicalRouteId, parseLogicalRouteId } from "@core/ports/llm";
import { dataHandlingSchema } from "@core/control-plane/types";
import { testHandling } from "@tests/helpers/control-plane";

const handling = dataHandlingSchema.parse(
  testHandling("vendor", "llm", {
    training: {
      usesContentByDefault: true,
      disabledBy: "request-param",
      requiredParams: { mip_opt_out: true },
    },
    retention: {
      defaultContentDays: 30,
      zdr: {
        available: true,
        activeForUs: false,
        requiredParams: { store: false },
        carveOuts: [],
      },
      metadataDays: "unknown",
    },
  })
);

describe("required parameters", () => {
  it("injects them so a call site cannot drop or flip them", () => {
    expect(withRequiredParams(handling, { model: "m" })).toEqual({
      model: "m",
      mip_opt_out: true,
      store: false,
    });
    expect(
      withRequiredParams(handling, { store: true, mip_opt_out: false })
    ).toEqual({ store: false, mip_opt_out: true });
  });

  it("throws before the network when one is absent", () => {
    expect(() => {
      assertRequiredParams(handling, { store: false });
    }).toThrow(RequiredParamMissingError);
  });

  // Exploit: `store: true` is a parameter that is present and wrong.
  it("throws when one is present with the wrong value", () => {
    expect(() => {
      assertRequiredParams(handling, { store: true, mip_opt_out: true });
    }).toThrow(/"store"/u);
  });

  it("passes when all are present", () => {
    expect(() => {
      assertRequiredParams(handling, { store: false, mip_opt_out: true });
    }).not.toThrow();
  });
});

describe("adapter definitions", () => {
  it("names missing variables, and treats blank as missing", () => {
    const definition = defineAdapter<"llm", never>({
      handling: testHandling("vendor", "llm"),
      requiredEnv: ["KEY_A", "KEY_B"],
      create: () => {
        throw new Error("not called");
      },
    });
    expect(definition.availability({})).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["KEY_A", "KEY_B"],
    });
    expect(definition.availability({ KEY_A: "x", KEY_B: "   " })).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["KEY_B"],
    });
    expect(definition.availability({ KEY_A: "x", KEY_B: "y" })).toEqual({
      available: true,
    });
  });

  it("hands a usable check the env beside its value, for a value good only against another (SNC1)", () => {
    const heard: [string, Readonly<Record<string, string | undefined>>][] = [];
    const definition = defineAdapter<"llm", never>({
      handling: testHandling("vendor", "llm"),
      requiredEnv: ["CHOSEN", "LIST"],
      usableEnv: {
        CHOSEN: (value, env) => {
          heard.push([value, env]);
          return (env.LIST ?? "").split(",").includes(value);
        },
      },
      refusedEnvIsError: ["CHOSEN"],
      create: () => {
        throw new Error("not called");
      },
    });
    const env = { CHOSEN: " b ", LIST: "a,b" };
    expect(definition.availability(env)).toEqual({ available: true });
    expect(heard).toEqual([["b", env]]);
    expect(definition.availability({ CHOSEN: "c", LIST: "a,b" })).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["CHOSEN"],
    });
    expect(definition.refusedEnvIsError).toEqual(["CHOSEN"]);
  });

  it("validates the declaration at import", () => {
    expect(() =>
      defineAdapter<"llm", never>({
        handling: {
          ...testHandling("vendor", "llm"),
          reviewBy: "not-a-date",
        },
        create: () => {
          throw new Error("not called");
        },
      })
    ).toThrow(/reviewBy/u);
  });

  it("refuses a third-party declaration with no evidence", () => {
    expect(() =>
      plannedAdapter({
        handling: testHandling("vendor", "llm", { evidence: [] }),
      })
    ).toThrow(/needs evidence/u);
  });

  it("makes a planned adapter report not built, and throw if created", () => {
    const definition = plannedAdapter<"llm", never>({
      handling: testHandling("vendor", "llm"),
      requiredEnv: ["KEY_A"],
    });
    expect(definition.status).toBe("planned");
    expect(definition.availability({ KEY_A: "x" })).toEqual({
      available: false,
      reason: "not_built",
      missingEnv: [],
    });
    expect(definition.availability({})).toEqual({
      available: false,
      reason: "not_built",
      missingEnv: ["KEY_A"],
    });
    expect(() =>
      definition.create({
        env: {},
        fetch,
        now: Date.now,
        routeFor: () => ({ model: "m" }),
      })
    ).toThrow(AdapterNotBuiltError);
  });
});

describe("logical route ids", () => {
  it("round-trips a route and market with no vendor model in it", () => {
    const id = logicalRouteId("browserWorker", "us");
    expect(id).toBe("route/browserWorker/us");
    expect(parseLogicalRouteId(id)).toEqual({
      route: "browserWorker",
      market: "us",
    });
  });

  it.each(["gpt-6-luna", "route/x", "route//us", "route/a/b/c", "openai/x/y"])(
    "refuses %s",
    (id) => {
      expect(parseLogicalRouteId(id)).toBeUndefined();
    }
  );
});
