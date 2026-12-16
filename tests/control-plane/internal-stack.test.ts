/**
 * The founders' best measured model (EQ12, EQ61; plan 6.1): a market's `internalStack` serves it
 * at `internal` and only there, through FD1's overlay, so beta and live never inherit it; only the
 * file may name one; `reply` alone moves, with OpenAI behind it in the same cell; the direct
 * Anthropic stack may never be a market's own stack and serves only once the operator's signed
 * acceptance is attested; and the doctor names whichever stack is assigned. BM1 built the switch that assigns
 * `openrouter-best` in the founders' three markets, which the file leaves off by their choice
 * (BM10); since ORF3 those three name `openrouter-fallback`, OpenAI first with OpenRouter behind it, the same models.
 * Against the real config, as it stands and with BM1's switch made (`tests/helpers/founders-on-opus.ts`).
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { resolveChain } from "@core/control-plane/chain";
import {
  buildAdapterCatalog,
  chainCandidates,
} from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { validateControlPlane } from "@core/control-plane/define";
import { runDoctor } from "@core/control-plane/doctor";
import {
  buildEffectiveControlPlane,
  controlPlaneTree,
  setAtPath,
} from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";
import {
  foundersOnOpus,
  foundersOnTheirOwnStack,
} from "@tests/helpers/founders-on-opus";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const now = Date.parse("2026-11-11T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);

/** The real file with the founders switched on (BM1), which the file leaves off (BM10). */
const switched = foundersOnOpus();

/** Each market that names an internal stack, with the stack it names. */
function internalStacksOf(file: ControlPlane) {
  return Object.entries(file.markets).flatMap(([id, market]) =>
    market.internalStack === undefined ? [] : [[id, market.internalStack]]
  );
}

/** A tree's table, to look inside, or nothing for a value or a list. */
function table(value: JsonValue | undefined) {
  return value instanceof Object && !Array.isArray(value) ? value : undefined;
}

/** Every path, down to a value, at which two trees differ: what an edit to the file touched. */
function changedPaths(
  before: JsonValue | undefined,
  after: JsonValue | undefined,
  at: readonly string[] = []
): string[] {
  const from = table(before);
  const to = table(after);
  if (from && to) {
    return [...new Set([...Object.keys(from), ...Object.keys(to)])].flatMap(
      (key) => changedPaths(from[key], to[key], [...at, key])
    );
  }
  return JSON.stringify(before) === JSON.stringify(after) ? [] : [at.join(".")];
}

function fileWith(edits: Readonly<Record<string, JsonValue>>) {
  const tree = Object.entries(edits).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  return validateControlPlane(tree);
}

function plane(file: ControlPlane, rows: Readonly<Record<string, JsonValue>>) {
  return buildEffectiveControlPlane({
    file,
    declarations,
    layers: [
      {
        source: "db",
        entries: Object.entries(rows).map(([path, value]) => ({ path, value })),
      },
    ],
  });
}

function worldOf(effective: ControlPlane): PolicyWorld {
  return {
    plane: effective,
    policyVersion: policyVersionOf(effective, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now,
    production: false,
    signoffs: everySignoff,
  };
}

const withBedrock = fileWith({
  "markets.in.internalStack": "claude-best-bedrock",
});
if (!withBedrock.ok) throw new Error(withBedrock.issues.join("\n"));

describe("the founders' internal stack (EQ61)", () => {
  it("is openrouter-fallback in the founders' three markets as the file stands (ORF3, ORV11), BM1's switch makes it openrouter-best there alone and changes nothing else, and every stack resolves", () => {
    for (const id of [
      "claude-best-bedrock",
      "claude-best-direct",
      "openai-best",
      "openrouter-best",
      "openrouter-fallback",
    ]) {
      expect(Object.hasOwn(controlPlane.stacks, id)).toBe(true);
    }
    expect(internalStacksOf(controlPlane)).toEqual([
      ["au", "openrouter-fallback"],
      ["in", "openrouter-fallback"],
      ["us", "openrouter-fallback"],
    ]);
    expect(internalStacksOf(switched)).toEqual([
      ["au", "openrouter-best"],
      ["in", "openrouter-best"],
      ["us", "openrouter-best"],
    ]);
    // The switch is three lines of the file, and nothing else moves with them.
    expect(
      changedPaths(
        controlPlaneTree(controlPlane),
        controlPlaneTree(switched)
      ).toSorted()
    ).toEqual([
      "markets.au.internalStack",
      "markets.in.internalStack",
      "markets.us.internalStack",
    ]);
  });

  it("serves a market standing at internal, and nothing else", () => {
    const at = (status: string) =>
      plane(withBedrock.plane, { "markets.in.status": status }).plane.markets
        .in;
    expect(at("internal")?.stack).toBe("claude-best-bedrock");
    for (const status of ["beta", "live", "waitlist"]) {
      expect(at(status)?.stack).toBe("openai-direct");
    }
  });

  it("can be taken away by a row, and never added or changed by one", () => {
    // Canada names none in the file, so a row cannot give it one.
    const added = plane(controlPlane, {
      "markets.ca.status": "internal",
      "markets.ca.internalStack": "claude-best-bedrock",
    });
    expect(added.rejected.flatMap((layer) => layer.issues).join(" ")).toContain(
      "markets.ca.internalStack"
    );
    expect(added.plane.markets.ca?.stack).toBe("openai-direct");
    // As the file stands India names openrouter-fallback (ORF3, ORV11), so a row cannot move its founders to
    // another, and with none named a row cannot give them one.
    const switchedOn = plane(controlPlane, {
      "markets.in.status": "internal",
      "markets.in.internalStack": "openrouter-best",
    });
    expect(
      switchedOn.rejected.flatMap((layer) => layer.issues).join(" ")
    ).toContain("markets.in.internalStack");
    expect(switchedOn.plane.markets.in?.stack).toBe("openrouter-fallback");
    const given = plane(foundersOnTheirOwnStack(), {
      "markets.in.status": "internal",
      "markets.in.internalStack": "openrouter-best",
    });
    expect(given.rejected.flatMap((layer) => layer.issues).join(" ")).toContain(
      "markets.in.internalStack"
    );
    expect(given.plane.markets.in?.stack).toBe("openai-direct");
    // Switched on, India names the founders' one, so a row cannot change it either.
    const changedOn = plane(switched, {
      "markets.in.status": "internal",
      "markets.in.internalStack": "claude-best-bedrock",
    });
    expect(
      changedOn.rejected.flatMap((layer) => layer.issues).join(" ")
    ).toContain("markets.in.internalStack");
    expect(changedOn.plane.markets.in?.stack).toBe("openrouter-best");
    const changed = plane(withBedrock.plane, {
      "markets.in.internalStack": "openai-best",
    });
    expect(changed.rejected).not.toEqual([]);
    const removed = plane(withBedrock.plane, {
      "markets.in.status": "internal",
    });
    expect(removed.plane.markets.in?.stack).toBe("claude-best-bedrock");
  });

  it("refuses a stack nobody defined", () => {
    const unknown = fileWith({ "markets.in.internalStack": "no-such-stack" });
    expect(unknown.ok).toBe(false);
  });

  it("keeps the direct Anthropic stack off any market's own stack", () => {
    const own = fileWith({ "markets.in.stack": "claude-best-direct" });
    expect(own.ok ? "" : own.issues.join(" ")).toContain(
      "may only be a market's internalStack"
    );
    expect(
      fileWith({ "markets.in.internalStack": "claude-best-direct" }).ok
    ).toBe(true);
  });
});

describe("reply alone moves (EQ61)", () => {
  const effective = plane(withBedrock.plane, {
    "markets.in.status": "internal",
  }).plane;

  it("puts reply on Claude with OpenAI behind it, and every other route on OpenAI", () => {
    const adapters = (route?: "reply" | "coordinator" | "compaction") =>
      chainCandidates(effective, "in", "llm", undefined, undefined, route).map(
        ({ adapter }) => adapter
      );
    expect(adapters("reply")).toEqual(["bedrock-anthropic", "openai"]);
    expect(adapters("coordinator")).toEqual(["openai"]);
    expect(adapters("compaction")).toEqual(["openai"]);
    // Asked for no route, a check of where words go sees every adapter any route reaches.
    expect(adapters()).toEqual(["openai", "bedrock-anthropic"]);
  });

  it("keeps quick questions on Jev, with Decisions behind it", () => {
    expect(
      chainCandidates(effective, "in", "llm", undefined, "message").map(
        ({ adapter }) => adapter
      )
    ).toEqual(["typesafe", "openai"]);
  });

  it("still lets a market's own adapter list win, so a kill reaches the reply too", () => {
    const killed = plane(withBedrock.plane, {
      "markets.in.status": "internal",
      "markets.in.overrides.llm.adapters": ["openai"],
    }).plane;
    expect(
      chainCandidates(killed, "in", "llm", undefined, undefined, "reply").map(
        ({ adapter }) => adapter
      )
    ).toEqual(["openai"]);
  });

  it("holds the direct adapter until the operator's signed acceptance is attested", () => {
    const direct = fileWith({
      "markets.in.internalStack": "claude-best-direct",
    });
    if (!direct.ok) throw new Error(direct.issues.join("\n"));
    const world = worldOf(
      plane(direct.plane, { "markets.in.status": "internal" }).plane
    );
    const resolution = resolveChain(world, "in", "llm", {
      route: "reply",
      internalSubject: true,
    });
    const anthropic = resolution.denied.find(
      (entry) => entry.adapter === "anthropic"
    );
    expect(
      anthropic?.decision.reasons.map((reason) => reason.detail).join(" ")
    ).toContain("anthropic-flagged-retention");
    expect(resolution.chain.map((entry) => entry.adapter)).toEqual(["openai"]);
  });
});

describe("the doctor (EQ61)", () => {
  const report = (file: ControlPlane, status: string) => {
    const effective = plane(file, { "markets.in.status": status });
    return runDoctor(worldOf(effective.plane), {
      rejected: effective.rejected,
      shadowedEnvPaths: effective.shadowedEnvPaths,
    });
  };

  it("names openrouter-fallback as the file stands (ORF3, ORV11), with who answers first on which routes, and each assigned stack once when switched on, in the founders' three markets alone (BM1)", () => {
    const assigned = (file: ControlPlane) =>
      runDoctor(worldOf(file), {
        rejected: [],
        shadowedEnvPaths: [],
      }).findings.filter(
        (finding) => finding.code === "stack.internal_assigned"
      );
    const asItStands = assigned(controlPlane);
    expect(asItStands.map((finding) => finding.market)).toEqual([
      "au",
      "in",
      "us",
    ]);
    for (const finding of asItStands) {
      expect(finding.detail).toBe(
        `At internal, ${finding.market ?? ""} runs on "openrouter-fallback" (EQ12), which beta and live never inherit; reply, coordinator, deep, vision, memory to openai, then openrouter.`
      );
    }
    expect(assigned(foundersOnTheirOwnStack())).toEqual([]);
    const switchedOn = assigned(switched);
    expect(switchedOn.map((finding) => finding.market)).toEqual([
      "au",
      "in",
      "us",
    ]);
    for (const finding of switchedOn) {
      expect(finding.detail).toContain('"openrouter-best"');
      expect(finding.detail).toContain("which beta and live never inherit");
    }
  });

  it("names the direct stack once assigned, and what Anthropic keeps", () => {
    const direct = fileWith({
      "markets.in.internalStack": "claude-best-direct",
    });
    if (!direct.ok) throw new Error(direct.issues.join("\n"));
    const named = report(direct.plane, "internal").findings.filter(
      (finding) =>
        finding.code === "stack.internal_assigned" && finding.market === "in"
    );
    expect(named).toHaveLength(1);
    expect(named[0]?.detail).toContain("claude-best-direct");
    expect(named[0]?.detail).toContain("up to 2 years");
  });
});
