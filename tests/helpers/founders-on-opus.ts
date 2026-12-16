/**
 * The founders' internal stacks against the real file.
 *
 * `foundersOnOpus`: the founders on Opus 5.5 (decision BM1), the switch the file leaves off (BM10).
 * The founders chose on 2026-11-14 to keep GPT-6.1 Terra for now, so no market in the file names
 * `openrouter-best`. The tests of what that stack does run here instead: the real control plane
 * with the one switch made, `internalStack: "openrouter-best"` in the founders' three markets,
 * built the way the eval scripts build a plane from edits (`planeWith`: the file's tree, each path
 * set, then the file's own validation), so it is exactly the real config plus the switch. Anything
 * else a test needs, such as the third attestation, goes on top as further edits.
 *
 * `foundersOnTheirOwnStack`: the real file with no internal stack in the founders' three markets,
 * as they ran before the founder put them on `openrouter-fallback` (ORF3, ORV11), so a test can say what a
 * switch changed against where they were.
 */
import controlPlane from "@config/control-plane";
import { openrouterFallbackRoutes } from "@config/models";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { jsonObjectSchema } from "@core/control-plane/types";
import { planeWith } from "../../scripts/lib/model-swap";

/** The markets the founders test from (TC1), the three the switch names. */
const foundersMarkets = ["au", "in", "us"];

/** The real file with the founders switched on, and these edits made after the switch. */
export function foundersOnOpus(
  edits: Readonly<Record<string, JsonValue>> = {}
): ControlPlane {
  return planeWith(controlPlane, [
    ...foundersMarkets.map((market): [string, JsonValue] => [
      `markets.${market}.internalStack`,
      "openrouter-best",
    ]),
    ...Object.entries(edits),
  ]);
}

/** The real file with the founders' three markets naming no internal stack, and nothing else. */
export function foundersOnTheirOwnStack(): ControlPlane {
  const tree = jsonObjectSchema.parse(controlPlaneTree(controlPlane));
  const markets = jsonObjectSchema.parse(tree.markets);
  const without = Object.fromEntries(
    Object.entries(markets).map(([id, market]) => {
      if (!foundersMarkets.includes(id)) return [id, market];
      const { internalStack: _left, ...rest } = jsonObjectSchema.parse(market);
      return [id, rest];
    })
  );
  const result = validateControlPlane({ ...tree, markets: without });
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}

/**
 * The real file with OpenRouter in FRONT of OpenAI on the founders' stack, the order the founder
 * first asked for (ORF3) and reversed the same day (ORV11), and OpenRouter's routes without their
 * own fallbacks, as ORF2 had them. The file never runs this way: it is how the tests of OpenRouter's
 * own refusals (an unlisted model, a picture in a tool's result, another model's answer, its 429s
 * and 402s) put it where its failure is the one that moves the route, so each refusal is still
 * proven against the real adapter, gate and route layer.
 */
export function openrouterInFront(
  plane: ControlPlane = controlPlane,
  edits: readonly (readonly [string, JsonValue])[] = []
): ControlPlane {
  const routes = Object.fromEntries(
    Object.entries(openrouterFallbackRoutes).map(([route, spec]) => {
      const { fallbacks: _ownFallbacks, ...rest } = spec;
      return [route, jsonObjectSchema.parse(JSON.parse(JSON.stringify(rest)))];
    })
  );
  const inFront = ["reply", "coordinator", "deep", "vision"].map(
    (route): [string, JsonValue] => [
      `stacks.openrouter-fallback.llm.routeAdapters.${route}`,
      ["openrouter", "openai"],
    ]
  );
  return planeWith(plane, [
    ["stacks.openrouter-fallback.llm.routes.openrouter", routes],
    ...inFront,
    ...edits,
  ]);
}

/** The real file without one attestation, as it stood before it was recorded. */
export function withoutAttestation(
  id: string,
  plane: ControlPlane = controlPlane
): ControlPlane {
  const tree = jsonObjectSchema.parse(controlPlaneTree(plane));
  const { [id]: _taken, ...kept } = jsonObjectSchema.parse(tree.attestations);
  const result = validateControlPlane({ ...tree, attestations: kept });
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}
