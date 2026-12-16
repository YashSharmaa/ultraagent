/** The real config against the real declarations. */
import { describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type * as PlaneModule from "@config/control-plane";
import { effectiveLlmRoute, resolveChain } from "@core/control-plane/chain";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { runDoctor } from "@core/control-plane/doctor";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";
import {
  buildEffectiveControlPlane,
  controlPlaneTree,
  setAtPath,
} from "@core/control-plane/overrides";
import { validateControlPlane } from "@core/control-plane/define";
import { llmRouteSchema } from "@core/control-plane/types";
import type {
  ControlPlane,
  JsonValue,
  LlmRouteTable,
} from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { defineAdapter } from "@core/ports/common";
import type { AdapterFor, AnyAdapterDefinition } from "@core/ports/catalog";
import { everySignoff, readEverySignoff } from "@tests/helpers/compliance";
import { testHandling } from "@tests/helpers/control-plane";
import {
  keepAttestationDaysAsWritten,
  madeUpAttestations,
} from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

/** After launch day, before any review date. A fixed clock, so no test time-bombs. */
const now = Date.parse("2026-11-10T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);

function worldOf(
  plane: ControlPlane,
  registry: readonly AnyAdapterDefinition[] = adapterRegistry
): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(registry),
    now,
    production: true,
    signoffs: everySignoff,
  };
}

/** The config with a set of overrides, the way `pnpm ctl set` would apply them. */
function withOverrides(entries: Readonly<Record<string, JsonValue>>) {
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "env",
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

/** The launch markets invited, which is where the rest of this file wants to look. */
function invited(entries: Readonly<Record<string, JsonValue>> = {}) {
  return withOverrides({
    "markets.us.status": "beta",
    "markets.ca.status": "beta",
    "markets.au.status": "beta",
    "markets.in.status": "beta",
    ...entries,
  });
}

function codesFor(
  plane: ControlPlane,
  market: string,
  port: "llm" | "browser"
) {
  return resolveChain(worldOf(plane), market, port, {
    betaAllowlisted: true,
  }).denied.map((entry) => ({
    adapter: entry.adapter,
    codes: entry.decision.reasons.map((reason) => reason.code),
  }));
}

function route(name: keyof LlmRouteTable) {
  return effectiveLlmRoute(controlPlane, "us", "openai", name);
}

function usMarket(plane: ControlPlane) {
  const us = plane.markets.us;
  if (!us) throw new Error("The config has no US market.");
  return us;
}

function atDay(day: string) {
  return Date.parse(`${day}T12:00:00Z`);
}

/** Direct OpenAI as if built, so policy is the only thing deciding between them. */
function builtOpenai(): AdapterFor<"llm"> {
  const declared = adapterRegistry.find((entry) => entry.id === "openai");
  if (!declared) throw new Error("No openai declaration.");
  return defineAdapter({
    handling: { ...declared.handling, port: "llm" },
    create: () => {
      throw new Error("Direct OpenAI must not be created in this market.");
    },
  });
}

describe("the default control plane", () => {
  it("is valid, and re-validates to itself", () => {
    expect(validateControlPlane(controlPlaneTree(controlPlane))).toEqual({
      ok: true,
      plane: controlPlane,
    });
  });

  it("names the product without the old name", () => {
    expect(controlPlane.product.name.length).toBeGreaterThan(0);
    // A former name, built here so this file does not carry it.
    const retired = new RegExp(["open[-_ ]?", "inst", "inct"].join(""), "iu");
    expect(controlPlane.product.name).not.toMatch(retired);
  });

  it.each(["us", "ca", "au", "in"])(
    "launches %s with telegram and imessage on and whatsapp off",
    (id) => {
      const market = controlPlane.markets[id];
      expect(market?.status).toBe("waitlist");
      expect(market?.target).toBe("beta");
      expect(market?.stack).toBe("openai-direct");
      expect(market?.channels.telegram?.enabled).toBe(true);
      expect(market?.channels.imessage?.enabled).toBe(true);
      expect(market?.channels.whatsapp?.enabled).toBe(false);
    }
  );

  it.each(["eu", "uk", "ch"])("holds %s", (id) => {
    expect(controlPlane.markets[id]?.status).toBe("hold");
  });

  it.each(["br", "tr"])("keeps %s on waitlist", (id) => {
    expect(controlPlane.markets[id]?.status).toBe("waitlist");
  });

  it("has a dev market that only exists outside production", () => {
    expect(controlPlane.markets.dev).toMatchObject({
      devOnly: true,
      countries: [],
    });
    expect(controlPlane.markets.dev?.channels.simulator?.enabled).toBe(true);
    const world = worldOf(controlPlane);
    expect(decide(world, { market: "dev" }).reasons[0]?.code).toBe(
      "market.dev_only"
    );
    expect(
      decide(
        { ...world, production: false },
        { market: "dev", betaAllowlisted: true }
      ).outcome
    ).toBe("allow");
  });

  it("gives every route in the stack a model", () => {
    const routes = controlPlane.stacks["openai-direct"]?.llm.routes.openai;
    expect(Object.keys(routes ?? {}).toSorted()).toEqual(
      llmRouteSchema.options.toSorted()
    );
  });

  it("uses the routes from the OpenAI research", () => {
    expect(route("triage").model).toBe("gpt-6-luna");
    // Reasoning `low` on the chat reply since SXS4-1, measured before and after on the battery.
    expect(route("reply")).toMatchObject({
      model: "gpt-6.1-terra",
      reasoning: "low",
      toolChoice: "none",
    });
    expect(route("coordinator")).toMatchObject({
      model: "gpt-6.1-terra",
      reasoning: "low",
    });
    // The newest large model, with the one before it behind and never Terra (LL12, LO2).
    expect(route("deep")).toMatchObject({
      model: "gpt-6.2-sol",
      reasoning: "low",
      fallbacks: ["gpt-6.1-sol"],
    });
    // The main model with 6.2 Sol behind it on failure, and no step-up: nothing acts on
    // `escalateTo` (CA7), so it is set on no route (ruling K17a).
    expect(route("browserWorker")).toMatchObject({
      model: "gpt-6.1-terra",
      fallbacks: ["gpt-6.2-sol"],
    });
    expect(route("browserWorker").escalateTo).toBeUndefined();
    expect(route("transcribe").model).toBe("gpt-transcribe");
  });

  it("hints a voice note's language only where a guess left alone goes wrong", () => {
    const hinting = Object.entries(controlPlane.markets).filter(
      ([, market]) => market.speechLanguages !== undefined
    );
    expect(hinting.map(([id]) => id)).toEqual(["in"]);
    expect(controlPlane.markets.in?.speechLanguages).toEqual(["hi", "en"]);
  });

  it("switches one market's model on one path without touching others", () => {
    const plane = withOverrides({
      "markets.au.overrides.llm.routes.openai.reply.model": "gpt-6-luna",
    });
    expect(effectiveLlmRoute(plane, "au", "openai", "reply").model).toBe(
      "gpt-6-luna"
    );
    expect(effectiveLlmRoute(plane, "us", "openai", "reply").model).toBe(
      "gpt-6.1-terra"
    );
  });
});

describe("the launch data policy", () => {
  it("allows global processing outright, and makes no in-country claim", () => {
    for (const id of ["us", "ca", "au", "in"]) {
      expect(controlPlane.markets[id]?.dataPolicy.allowProcessingIn).toContain(
        "GLOBAL"
      );
    }
    const openai = adapterRegistry.find((entry) => entry.id === "openai");
    expect(openai?.handling.processing).toMatchObject({
      geo: "GLOBAL",
      enforcement: "none",
    });
  });

  it("passes direct OpenAI on policy in every launch market, with the exception named", () => {
    for (const market of ["us", "ca", "au", "in"]) {
      const decision = decide(worldOf(invited()), {
        market,
        port: "llm",
        adapter: "openai",
        betaAllowlisted: true,
      });
      expect(decision.outcome).toBe("allow");
      expect(decision.reasons.map((reason) => reason.code)).toEqual([
        "allow.no_rule_needed",
      ]);
      expect(decision.exceptions).toEqual([
        { id: "abuse-carveout", adapter: "openai", covers: ["atRest"] },
      ]);
    }
  });

  it("denies Kernel on policy until someone records its training position", () => {
    expect(codesFor(invited(), "us", "browser")[0]).toEqual({
      adapter: "kernel",
      // Built against a fake, and still denied on policy: its terms are not on record (BW9).
      codes: ["policy.training_unknown"],
    });
  });

  it("states that markets outside the US accept data at rest in the US", () => {
    for (const id of ["ca", "au", "in"]) {
      expect(controlPlane.markets[id]?.dataPolicy.allowAtRestIn).toEqual([
        "US",
      ]);
    }
    expect(controlPlane.cell.atRest).toBe("US");
  });

  // Audit of wave 3c, VA4: a worker tool asks about its feature with its effect class, or the
  // policy gates it as the worst case and no rule allows it, whatever the feature says.
  it("allows a worker tool's feature only when the market has it on, asked with its effect class", () => {
    const ask = (plane: ControlPlane, tool: string, feature: string) =>
      decide(worldOf(plane), {
        market: "us",
        tool,
        port: "browser",
        effectClass: "reversible",
        features: [feature],
        betaAllowlisted: true,
      }).outcome;
    expect(ask(invited(), "fill_stand_ins", "bookingStandIns")).toBe("deny");
    expect(
      ask(
        invited({ "markets.us.features.bookingStandIns": true }),
        "fill_stand_ins",
        "bookingStandIns"
      )
    ).toBe("allow");
    expect(ask(invited(), "site_recipe", "browserRecipes")).toBe("allow");
    // Asked with no effect class, it is gated and refused even with the feature on.
    expect(
      decide(worldOf(invited()), {
        market: "us",
        tool: "site_recipe",
        port: "browser",
        features: ["browserRecipes"],
        betaAllowlisted: true,
      }).outcome
    ).toBe("deny");
  });

  it("keeps the WhatsApp rule in force even if the toggle is flipped", () => {
    const plane = invited({
      "markets.us.channels.whatsapp.enabled": true,
    });
    const decision = decide(worldOf(plane), {
      market: "us",
      port: "channel",
      channel: "whatsapp",
      adapter: "whatsapp-cloud",
      betaAllowlisted: true,
    });
    expect(decision.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining(["rules.denied", "policy.policy_gated"])
    );
    expect(
      decision.reasons.find((reason) => reason.code === "rules.denied")?.rule
    ).toBe("wa-general-purpose");
  });

  // Deleting the rule must not open WhatsApp in a market Meta does not allow.
  it("keeps the vendor's own gate when the WhatsApp rule is switched off", () => {
    const plane = invited({
      "markets.us.channels.whatsapp.enabled": true,
      "rules.wa-general-purpose.enabled": false,
    });
    const decision = decide(worldOf(plane), {
      market: "us",
      port: "channel",
      channel: "whatsapp",
      adapter: "whatsapp-cloud",
      betaAllowlisted: true,
    });
    expect(decision.reasons.map((reason) => reason.code)).toContain(
      "policy.policy_gated"
    );
  });

  it("requires approval for irreversible tools and allows reversible ones", () => {
    const world = worldOf(invited());
    const action = { market: "us", tool: "t", betaAllowlisted: true };
    expect(
      decide(world, { ...action, effectClass: "irreversible" }).outcome
    ).toBe("require_approval");
    expect(
      decide(world, { ...action, effectClass: "reversible" }).outcome
    ).toBe("allow");
    expect(decide(world, { ...action, effectClass: "read" }).outcome).toBe(
      "allow"
    );
    expect(decide(world, action).outcome).toBe("deny");
  });
});

describe("the OpenAI account attestation", () => {
  const openaiCodes = (plane: ControlPlane, at = now, market = "us") =>
    decide(
      {
        ...worldOf({
          ...plane,
          markets: {
            ...plane.markets,
            us: { ...usMarket(plane), status: "beta", reviewBy: "2030-01-01" },
          },
        }),
        now: at,
      },
      { market, port: "llm", adapter: "openai", betaAllowlisted: true }
    ).reasons.map((reason) => reason.code);

  it("ships unrecorded, so a raised market denies OpenAI until the operator attests their own account", async () => {
    const shipped = (
      await vi.importActual<typeof PlaneModule>("@config/control-plane")
    ).default;
    expect(shipped.attestations).toEqual({});
    expect(openaiCodes(shipped)).toContain("policy.attestation_missing");
  });

  it("is recorded, where a deployment attests it, with what, value, who and when", () => {
    const attestation = controlPlane.attestations["openai-org-data-sharing"];
    expect(attestation?.checked).toContain(
      "Share inputs and outputs with OpenAI"
    );
    expect(attestation?.value).toBe("Disabled");
    expect(attestation?.by.length).toBeGreaterThan(0);
    expect(attestation?.at).toBe(
      madeUpAttestations["openai-org-data-sharing"].at
    );
  });

  it.each(["openai", "openai-transcribe", "openai-web-search"])(
    "is required by %s",
    (id) => {
      const definition = adapterRegistry.find((entry) => entry.id === id);
      expect(definition?.handling.requiredAttestations[0]?.id).toBe(
        "openai-org-data-sharing"
      );
    }
  );

  it("denies OpenAI if the setting is recorded as anything else", () => {
    const plane = withOverrides({
      "attestations.openai-org-data-sharing.value": "Enabled",
    });
    expect(openaiCodes(plane)).toContain("policy.attestation_false");
  });

  it("denies OpenAI if it is missing", () => {
    const plane = withOverrides({ attestations: {} });
    expect(openaiCodes(plane)).toContain("policy.attestation_missing");
  });

  it("holds through the re-check date and lapses the day after", () => {
    expect(openaiCodes(controlPlane, atDay("2027-02-02"))).not.toContain(
      "policy.attestation_expired"
    );
    expect(openaiCodes(controlPlane, atDay("2027-02-03"))).toContain(
      "policy.attestation_expired"
    );
  });

  it("exempts the dev market, which has synthetic data only", () => {
    const plane = withOverrides({ attestations: {} });
    const decision = decide(
      { ...worldOf(plane), production: false },
      { market: "dev", port: "llm", adapter: "openai", betaAllowlisted: true }
    );
    expect(decision.reasons.map((reason) => reason.code)).toEqual([
      "allow.no_rule_needed",
    ]);
  });

  it("has the doctor name exactly what to go and check", () => {
    const plane = withOverrides({ attestations: {} });
    const report = runDoctor(worldOf(plane), {
      rejected: [],
      shadowedEnvPaths: [],
    });
    const finding = report.findings.find(
      (item) =>
        item.code === "attestation_missing" && item.detail.includes('"openai"')
    );
    expect(finding?.detail).toContain("Share inputs and outputs with OpenAI");
    expect(finding?.detail).toContain('"Disabled"');
  });
});

describe("flipping a market to a stricter policy", () => {
  // Modelled on the seed registry's Claude on Bedrock Australia row.
  const auRoutes = {
    triage: { model: "au-model" },
    reply: { model: "au-model" },
    coordinator: { model: "au-model" },
    deep: { model: "au-model" },
    browserWorker: { model: "au-model" },
    vision: { model: "au-model" },
    transcribe: { model: "au-model" },
    compaction: { model: "au-model" },
    memory: { model: "au-model" },
    judge: { model: "au-model" },
  };
  const inCountry = {
    geo: "country:AU",
    scope: "country",
    enforcement: "endpoint-bound",
  } as const;

  const replies: string[] = [];
  function fixtureLlm(id: string): AdapterFor<"llm"> {
    return defineAdapter({
      handling: testHandling(id, "llm", {
        processing: inCountry,
        atRest: inCountry,
        metadata: inCountry,
      }),
      create: () => ({
        decide: () => Promise.reject(new Error("unused")),
        runtimeModel: () => Promise.reject(new Error("unused")),
        complete: () => {
          replies.push(id);
          return Promise.resolve({
            text: "from the compliant adapter",
            toolCalls: [],
            finishReason: "stop",
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          });
        },
      }),
    });
  }

  const registry: readonly AnyAdapterDefinition[] = [
    ...adapterRegistry.filter((entry) => entry.id !== "openai"),
    builtOpenai(),
    fixtureLlm("au-in-country"),
  ];

  // Every stack Australia may serve on carries the fixture's routes: its own, and the founders'
  // internal ones, which its adapter list reaches at `internal` (decisions BM1 and ORF3).
  const stackFile = [
    "openai-direct",
    "openrouter-best",
    "openrouter-fallback",
  ].reduce<JsonValue>(
    (tree, stack) =>
      setAtPath(tree, `stacks.${stack}.llm.routes.au-in-country`, auRoutes),
    controlPlaneTree(controlPlane)
  );
  const validated = validateControlPlane(stackFile);
  if (!validated.ok) throw new Error(validated.issues.join("\n"));

  const twoAdapterChain = {
    "markets.au.overrides.llm.adapters": ["openai", "au-in-country"],
    "markets.au.status": "live",
    "markets.au.dataPolicy.allowAtRestIn": ["US", "country:AU"],
  };

  function effectiveWith(entries: Readonly<Record<string, JsonValue>>) {
    const tree = Object.entries(entries).reduce<JsonValue>(
      (current, [path, value]) => setAtPath(current, path, value),
      stackFile
    );
    const result = validateControlPlane(tree);
    if (!result.ok) throw new Error(result.issues.join("\n"));
    return result.plane;
  }

  const permissive = effectiveWith(twoAdapterChain);
  const strict = effectiveWith({
    ...twoAdapterChain,
    "markets.au.dataPolicy.allowProcessingIn": ["country:AU"],
  });

  function adaptersIn(plane: ControlPlane) {
    return resolveChain(worldOf(plane, registry), "au", "llm").chain.map(
      (entry) => entry.adapter
    );
  }

  it("uses direct OpenAI first while the market allows global processing", () => {
    expect(adaptersIn(permissive)).toEqual(["openai", "au-in-country"]);
  });

  it("denies direct OpenAI and chooses the compliant adapter when it does not", () => {
    expect(adaptersIn(strict)).toEqual(["au-in-country"]);
    const resolution = resolveChain(worldOf(strict, registry), "au", "llm");
    expect(resolution.denied[0]?.adapter).toBe("openai");
    expect(
      resolution.denied[0]?.decision.reasons.map((reason) => reason.code)
    ).toEqual(["policy.processing_geo_not_allowed"]);
  });

  it("routes a real call to the compliant adapter and never builds OpenAI", async () => {
    const composition = createComposition({
      file: strict,
      registry,
      readEnv: (name) =>
        name === "CONTROL_PLANE_OVERRIDES" ? undefined : "present",
      readSignoffs: readEverySignoff,
      production: true,
      now: () => now,
    });
    const reply = await composition
      .stackFor("au")
      .llm.complete(
        { route: "reply", messages: [] },
        { market: "au", signal: new AbortController().signal }
      );
    expect(reply.text).toBe("from the compliant adapter");
    expect(replies).toContain("au-in-country");
  });

  it("reaches the same result by override, with no code change", () => {
    const effective = buildEffectiveControlPlane({
      file: permissive,
      declarations,
      layers: [
        {
          source: "env",
          entries: [
            {
              path: "markets.au.dataPolicy.allowProcessingIn",
              value: ["country:AU"],
            },
          ],
        },
      ],
    });
    expect(adaptersIn(effective.plane)).toEqual(["au-in-country"]);
  });

  it("is a typed error, not a fallthrough, when nothing compliant is listed", () => {
    const plane = invited({
      "markets.au.dataPolicy.allowProcessingIn": ["country:AU"],
    });
    const resolution = resolveChain(worldOf(plane), "au", "llm", {
      betaAllowlisted: true,
    });
    expect(resolution.chain).toEqual([]);
    expect(resolution.error?.code).toBe("chain.empty");
    expect(resolution.error?.reasons.map((reason) => reason.code)).toContain(
      "policy.processing_geo_not_allowed"
    );
  });

  it("says this cell cannot serve a market that wants data at rest elsewhere", () => {
    const plane = effectiveWith({
      ...twoAdapterChain,
      "markets.au.dataPolicy.allowProcessingIn": ["country:AU"],
      "markets.au.dataPolicy.allowAtRestIn": ["country:AU"],
    });
    const resolution = resolveChain(worldOf(plane, registry), "au", "llm");
    expect(resolution.chain).toEqual([]);
    expect(
      resolution.denied.flatMap((entry) =>
        entry.decision.reasons.map((reason) => reason.code)
      )
    ).toContain("cell.at_rest_not_allowed");
  });
});

describe("the off markets, if flipped on without doing the work", () => {
  it.each(["eu", "uk"])("%s still cannot use direct OpenAI", (market) => {
    const plane = withOverrides({ [`markets.${market}.status`]: "live" });
    const decision = decide(worldOf(plane), {
      market,
      port: "llm",
      adapter: "openai",
    });
    const codes = decision.reasons.map((reason) => reason.code);
    expect(decision.outcome).toBe("deny");
    expect(codes).toContain("policy.processing_geo_not_allowed");
    expect(codes).toContain("cell.at_rest_not_allowed");
  });
});

describe("market resolution from a phone number", () => {
  it.each([
    ["US", "+12025550199", "us", "US", "1"],
    ["Canada, Toronto", "+14165550123", "ca", "CA", "1"],
    ["Canada, Vancouver", "+16045550123", "ca", "CA", "1"],
    ["Australia", "+61412345678", "au", "AU", "61"],
    ["India", "+919876543210", "in", "IN", "91"],
  ])(
    "resolves %s, whose status serves nobody yet",
    (_name, phone, market, country, code) => {
      expect(resolveMarketForPhone(controlPlane, phone)).toEqual({
        outcome: "market",
        market,
        status: "waitlist",
        country,
        callingCode: code,
        e164: phone,
        serviceable: false,
      });
    }
  );

  it.each([
    ["UK", "+442079460958", "uk", "GB", "44"],
    // These ranges are the Crown dependencies, and they share +44 with the UK.
    ["a UK range on Guernsey", "+447911123456", "uk", "GG", "44"],
    ["Germany", "+4915112345678", "eu", "DE", "49"],
    ["France", "+33612345678", "eu", "FR", "33"],
  ])("reports %s as held", (_name, phone, market, country, code) => {
    expect(resolveMarketForPhone(controlPlane, phone)).toEqual({
      outcome: "market",
      market,
      status: "hold",
      country,
      callingCode: code,
      e164: phone,
      serviceable: false,
    });
  });

  it.each([
    ["Brazil", "+5511987654321", "br", "BR"],
    ["Türkiye", "+905321234567", "tr", "TR"],
    // +1 is shared by many countries. Jamaica must not be treated as the US.
    ["Jamaica", "+18765550123", "jm", "JM"],
    ["the Bahamas", "+12425550123", "bs", "BS"],
    ["Japan", "+819012345678", "jp", "JP"],
  ])("reports %s on waitlist", (_name, phone, market, country) => {
    expect(resolveMarketForPhone(controlPlane, phone)).toMatchObject({
      outcome: "market",
      market,
      status: "waitlist",
      country,
      serviceable: false,
    });
  });

  it.each([
    ["garbage", "not a number"],
    ["too short", "+123"],
    ["an unassigned calling code", "+999123456789"],
    ["an invalid area code on +1", "+15555550100"],
    // Exploit: a number with no + must not be guessed into a market.
    ["no country code", "2125550123"],
    ["digits with no plus", "12025550199"],
    // None of these is E.164, however forgiving a phone parser is about them.
    ["a tel link", "tel:+12025550123"],
    ["a tel link with a context", "tel:2025550123;phone-context=+1"],
    ["an extension", "+12025550123;ext=5"],
    ["a short extension", "+12025550123x5"],
    ["spacing and brackets", "+1 (202) 555-0123"],
    ["padding", " +12025550123 "],
    ["a bidi mark", "\u202A+12025550123\u202C"],
    ["a zero-width space", "+1202\u200B5550123"],
    ["a null byte", "+12025550123\0"],
  ])("reports %s as invalid and guesses nothing", (_name, phone) => {
    expect(resolveMarketForPhone(controlPlane, phone)).toMatchObject({
      outcome: "unknown",
      reason: "invalid_number",
    });
  });

  // Held like the rest of Europe, whatever the calling code.
  it.each([
    ["Switzerland", "+41791234567", "ch", "CH"],
    ["Aland", "+358181234567", "eu", "AX"],
    ["Reunion", "+262692123456", "fr-overseas", "RE"],
    ["Guadeloupe", "+590690123456", "fr-overseas", "GP"],
    ["Svalbard", "+4779123456", "eu", "SJ"],
  ])("reports %s as held", (_name, phone, market, country) => {
    expect(resolveMarketForPhone(controlPlane, phone)).toMatchObject({
      outcome: "market",
      market,
      status: "hold",
      country,
    });
  });

  it("never resolves a phone number to the dev market", () => {
    for (const phone of ["+12025550199", "+14165550123", "+919876543210"]) {
      const resolution = resolveMarketForPhone(controlPlane, phone);
      expect(resolution.outcome === "market" && resolution.market).not.toBe(
        "dev"
      );
    }
    expect(controlPlane.markets.dev?.countries).toEqual([]);
  });

  it("reports a live market as serviceable", () => {
    const plane = withOverrides({ "markets.us.status": "live" });
    expect(resolveMarketForPhone(plane, "+12025550199")).toMatchObject({
      status: "live",
      serviceable: true,
    });
  });

  it("reports a waitlist market as not serviceable", () => {
    const plane = withOverrides({ "markets.us.status": "waitlist" });
    expect(resolveMarketForPhone(plane, "+12025550199")).toMatchObject({
      status: "waitlist",
      serviceable: false,
    });
  });
});

describe("the doctor on the real config", () => {
  it("passes on the file config, since no market claims to be live yet", () => {
    const report = runDoctor(worldOf(controlPlane), {
      rejected: [],
      shadowedEnvPaths: [],
    });
    expect(
      report.findings.filter((finding) => finding.severity === "error")
    ).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("fails the moment a market claims to be live with a channel that cannot serve", () => {
    const plane = invited({ "markets.us.status": "live" });
    const report = runDoctor(
      { ...worldOf(plane), envFor: () => ({}) },
      { rejected: [], shadowedEnvPaths: [] }
    );
    expect(report.ok).toBe(false);
    expect(
      report.findings
        .filter((finding) => finding.severity === "error")
        .map((finding) => [finding.code, finding.port])
    ).toEqual(
      expect.arrayContaining([["market.required_port_empty", "channel"]])
    );
  });

  it("does not let a broken dev market stop a server from starting", () => {
    const plane = withOverrides({
      "markets.dev.channels.simulator.enabled": true,
    });
    const report = runDoctor(
      {
        ...worldOf(plane, adapterRegistry),
        production: false,
        envFor: () => ({}),
      },
      { rejected: [], shadowedEnvPaths: [] }
    );
    const dev = report.findings.filter((finding) => finding.market === "dev");
    expect(dev.length).toBeGreaterThan(0);
    expect(dev.map((finding) => finding.severity)).not.toContain("error");
  });
});
