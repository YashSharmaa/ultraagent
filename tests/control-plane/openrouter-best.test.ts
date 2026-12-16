/**
 * The founders' best-model stack, `openrouter-best` (decisions BM1, BM3 and BM5; EQ12, EQ61):
 * `reply` alone moves, to Opus 5.5 through OpenRouter, with Sonnet 5.5 behind it there and OpenAI's
 * own reply route behind both; every other route, triage, quick questions on Jev, the look-back and
 * compaction are `openai-direct`'s; the routes ask nothing the models' listings do not take; and
 * the adapter's three attestations hold it, so the one still missing denies it cleanly to OpenAI,
 * and the doctor names that one alone. Against the real config: as the file stands, where nobody
 * runs on the stack (BM10) and the founders run `openrouter-fallback` (ORF3, ORV11), and with the switch
 * made (`tests/helpers/founders-on-opus.ts`) wherever a case needs the founders on it.
 */
import { describe, expect, it } from "vitest";
import { openrouterTier } from "@adapters/llm/openrouter/tiers";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { openaiRoutes } from "@config/models";
import { effectiveLlmRoute, resolveChain } from "@core/control-plane/chain";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { runDoctor } from "@core/control-plane/doctor";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane } from "@core/control-plane/types";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";
import {
  foundersOnOpus,
  withoutAttestation,
} from "@tests/helpers/founders-on-opus";
import {
  keepAttestationDaysAsWritten,
  madeUpAttestations,
} from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const opus = "anthropic/claude-opus-5.5";
const sonnet = "anthropic/claude-sonnet-5.5";
const founders = ["au", "in", "us"];
const declarations = adapterRegistry.map((definition) => definition.handling);
const openrouter = adapterRegistry.find(({ id }) => id === "openrouter");

const best = controlPlane.stacks["openrouter-best"];
const direct = controlPlane.stacks["openai-direct"];
if (!best || !direct) throw new Error("A stack is missing from the file.");
const table = best.llm.routes.openrouter;
if (!table) throw new Error("The founders' stack has no OpenRouter routes.");

/** The real file with the founders switched on, and nothing else changed. */
const switched = foundersOnOpus();

/** The founders' markets at `internal`, as their running bot has them. */
function atInternal(file: ControlPlane) {
  return buildEffectiveControlPlane({
    file,
    declarations,
    layers: [
      {
        source: "db",
        entries: founders.map((market) => ({
          path: `markets.${market}.status`,
          value: "internal",
        })),
      },
    ],
  }).plane;
}

/** The markets that run on the founders' stack in a plane as served. */
function onTheStack(effective: ControlPlane) {
  return Object.entries(effective.markets).flatMap(([id, market]) =>
    market.stack === "openrouter-best" ? [id] : []
  );
}

/** With OpenRouter's key in the environment, so the attestations are all that stands. */
function worldOf(plane: ControlPlane): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    // After the third attestation was read (2026-11-17, about 18:04 IST; ORV13).
    now: Date.parse("2026-11-17T14:00:00Z"),
    production: false,
    signoffs: everySignoff,
    envFor: () => ({
      OPENROUTER_API_KEY: "made-up-openrouter-key",
      OPENAI_API_KEY: "made-up-openai-key",
    }),
  };
}

describe("the founders' stack moves reply alone (BM1)", () => {
  it("is internal only, and every part but reply's adapters is openai-direct's", () => {
    expect(best.internalOnly).toBe(true);
    expect(best.llm.routeAdapters).toEqual({ reply: ["openrouter", "openai"] });
    expect(best.llm.adapters).toEqual(direct.llm.adapters);
    expect(best.llm.routes.openai).toEqual(direct.llm.routes.openai);
    expect(best.llm.decide).toEqual(direct.llm.decide);
    expect(best.llm.decideModels).toEqual(direct.llm.decideModels);
    expect(Object.keys(best.llm.routes).toSorted()).toEqual([
      "openai",
      "openrouter",
    ]);
    const { llm: _bestLlm, internalOnly: _bestOnly, ...bestPorts } = best;
    const {
      llm: _directLlm,
      internalOnly: _directOnly,
      ...directPorts
    } = direct;
    expect(bestPorts).toEqual(directPorts);
  });

  it("puts Opus 5.5 on reply with Sonnet 5.5 behind it, and the same two on a reply that asks for tools", () => {
    for (const route of ["reply", "coordinator"] as const) {
      expect(table[route]).toMatchObject({
        model: opus,
        reasoning: "low",
        fallbacks: [sonnet],
        contextWindowTokens: 1_000_000,
      });
    }
    expect(table.reply).toMatchObject({
      toolChoice: "none",
      listTools: false,
      maxOutputTokens: 2500,
    });
  });

  it("asks nothing either model's listing does not take, and says the one setting OpenRouter never takes", () => {
    for (const route of ["reply", "coordinator"] as const) {
      expect(
        openrouter?.checkRoute?.(llmRouteSpecSchema.parse(table[route]))
      ).toEqual([]);
      for (const model of [opus, sonnet]) {
        expect(
          openrouterTier(model, llmRouteSpecSchema.parse(table[route]), {
            promptCacheKey: "made-up-cache-key",
          })
        ).toEqual({
          reasoningEffort: "low",
          textVerbosity: undefined,
          completionTokens: false,
          degraded: [
            { setting: "promptCacheKey", asked: "set", sent: "not sent" },
          ],
        });
      }
    }
  });

  it("leaves OpenAI's reply route, behind it, exactly as the founders had it", () => {
    const file = atInternal(controlPlane);
    const plane = atInternal(switched);
    // As the file stands nobody runs on it (BM10); switched on, the founders' three alone (BM1).
    expect(onTheStack(file)).toEqual([]);
    expect(onTheStack(plane).toSorted()).toEqual(founders);
    for (const market of founders) {
      // As the file stands the founders run OpenAI with OpenRouter behind it, the same models (ORF3, ORV11).
      expect(file.markets[market]?.stack).toBe("openrouter-fallback");
      expect(plane.markets[market]?.stack).toBe("openrouter-best");
      expect(effectiveLlmRoute(plane, market, "openai", "reply")).toEqual(
        openaiRoutes.reply
      );
      expect(effectiveLlmRoute(plane, market, "openai", "reply")).toEqual(
        effectiveLlmRoute(file, market, "openai", "reply")
      );
      expect(effectiveLlmRoute(plane, market, "openai", "reply").model).toBe(
        "gpt-6.1-terra"
      );
    }
  });
});

describe("the attestations hold it (BM5)", () => {
  it("has all three where a deployment attests them, the third its own reading (ORV13)", () => {
    expect(Object.keys(controlPlane.attestations)).toEqual(
      expect.arrayContaining([
        "openrouter-zdr-only",
        "openrouter-no-training",
        "openrouter-no-logging",
      ])
    );
    expect(controlPlane.attestations["openrouter-no-logging"]).toMatchObject({
      value: "Off",
      at: madeUpAttestations["openrouter-no-logging"].at,
    });
  });

  it("with the third taken out, denies OpenRouter on it alone, and the founders' reply goes to OpenAI", () => {
    const world = worldOf(
      atInternal(withoutAttestation("openrouter-no-logging", switched))
    );
    for (const market of founders) {
      const resolution = resolveChain(world, market, "llm", {
        route: "reply",
        internalSubject: true,
      });
      expect(resolution.chain.map((entry) => entry.adapter)).toEqual([
        "openai",
      ]);
      const denied = resolution.denied.find(
        (entry) => entry.adapter === "openrouter"
      );
      expect(denied?.decision.reasons.map((reason) => reason.code)).toEqual([
        "policy.attestation_missing",
      ]);
      const said = denied?.decision.reasons
        .map((reason) => reason.detail)
        .join(" ");
      expect(said).toContain('"openrouter-no-logging"');
      expect(said).not.toContain('"openrouter-zdr-only"');
      expect(said).not.toContain('"openrouter-no-training"');
    }
  });

  it("puts OpenRouter first once the third is recorded", () => {
    const world = worldOf(
      atInternal(
        foundersOnOpus({
          "attestations.openrouter-no-logging": {
            checked: "OpenRouter settings, Observability",
            value: "Off",
            by: "This test",
            at: "2026-11-14",
          },
        })
      )
    );
    for (const market of founders) {
      const resolution = resolveChain(world, market, "llm", {
        route: "reply",
        internalSubject: true,
      });
      expect(resolution.chain.map((entry) => entry.adapter)).toEqual([
        "openrouter",
        "openai",
      ]);
      expect(resolution.denied).toEqual([]);
    }
  });

  it("has the doctor name exactly the one to re-check, and what to look at", () => {
    // As the file stands it names none (ORV13); with the third taken out, it names that one, before
    // the switch and with the switch made.
    const asItStands = runDoctor(worldOf(atInternal(controlPlane)), {
      rejected: [],
      shadowedEnvPaths: [],
    }).findings.filter((finding) =>
      /"openrouter-(?:zdr-only|no-training|no-logging)"/u.test(finding.detail)
    );
    expect(asItStands).toEqual([]);
    for (const file of [controlPlane, switched].map((plane) =>
      withoutAttestation("openrouter-no-logging", plane)
    )) {
      const { findings } = runDoctor(worldOf(atInternal(file)), {
        rejected: [],
        shadowedEnvPaths: [],
      });
      // Any finding that names one of the adapter's three attestations.
      const named = findings.filter((finding) =>
        /"openrouter-(?:zdr-only|no-training|no-logging)"/u.test(finding.detail)
      );
      // Memory search's adapter carries the same account's attestation since round l12 (LM7), for
      // its reranker, so the one setting is named once for each adapter that rests on it.
      expect(named.map((finding) => finding.code)).toEqual([
        "attestation_missing",
        "attestation_missing",
      ]);
      expect(named.map((finding) => finding.detail.split(":")[0])).toEqual([
        'Adapter "openrouter"',
        'Adapter "openai-openrouter-memory"',
      ]);
      expect(named[0]?.detail).toContain(
        'Adapter "openrouter": No attestation "openrouter-no-logging" is recorded.'
      );
      expect(named[0]?.detail).toContain("Private Input & Output Logging");
      expect(named[0]?.detail).toContain('It must read "Off".');
    }
  });
});
