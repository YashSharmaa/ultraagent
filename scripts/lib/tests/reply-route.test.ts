/**
 * Ruling K1's measurement at $0 (W38, P6): the three arms are the founders' reply route as the
 * control plane would take them, the whole run fits under the $1.50 cap at its default size, the
 * drafts rubric reads written drafts as a person would, and the rule reads written numbers into
 * K1's one choice. Every number and draft here is made up.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { resolveChain } from "@core/control-plane/chain";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { createComposition } from "@compose/stack";
import { adapterRegistry } from "@compose/registry";
import {
  armEdits,
  armUsd,
  capUsd,
  chooseReplySetting,
  defaultSize,
  draftCases,
  foundersMarket,
  k1Table,
  replyArms,
  scoreDraft,
} from "../reply-route";
import type { ArmResult } from "../reply-route";
import { deployedBody } from "@config/prompts/seeds";

/** The system prompt the measurement sends, as the runner reads it, priced at its own size. */
const promptCharacters = [
  deployedBody("instruction/root"),
  deployedBody("instruction/role.root"),
].join("\n\n").length;

function planeFor(edits: readonly [string, JsonValue][]) {
  const tree = edits.reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const checked = validateControlPlane(tree);
  if (!checked.ok) throw new Error(checked.issues.join("\n"));
  return checked.plane;
}

describe("the arms", () => {
  it("are the founders' reply route as the plane takes each, with OpenAI direct answering first", async () => {
    const firsts = await Promise.all(
      replyArms.map(async (arm) => {
        const world = await createComposition({
          file: planeFor(armEdits(arm)),
          registry: adapterRegistry,
          readEnv: (name) =>
            name === "OPENAI_API_KEY" ? "test-key" : undefined,
          production: false,
        }).world();
        return resolveChain(world, foundersMarket, "llm", {
          route: "reply",
          internalSubject: true,
        }).chain[0]?.adapter;
      })
    );
    expect(firsts).toEqual(["openai", "openai", "openai"]);
    // Every arm states its reasoning on the reply route alone, so K1's baseline still measures
    // none now that today's route is low (SXS4-1), where it had read the route's own.
    expect(
      replyArms.map((arm) =>
        armEdits(arm).filter(([path]) => path.endsWith(".reply.reasoning"))
      )
    ).toEqual([
      [["markets.us.overrides.llm.routes.openai.reply.reasoning", "none"]],
      [["markets.us.overrides.llm.routes.openai.reply.reasoning", "low"]],
      [["markets.us.overrides.llm.routes.openai.reply.reasoning", "low"]],
    ]);
  });

  it("measures today's route first, and keeps Terra behind Sol", () => {
    expect(replyArms.map((arm) => arm.id)).toEqual([
      "terra-none",
      "terra-low",
      "sol-low",
    ]);
    const solArm = replyArms[2];
    const terraArm = replyArms[0];
    expect(solArm?.edits.fallbacks).toContain(terraArm?.model);
  });

  it("fits the whole measurement under the cap at its default size", () => {
    const total = replyArms.reduce(
      (sum, arm) => sum + armUsd(arm, defaultSize, promptCharacters),
      0
    );
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThan(capUsd);
  });
});

describe("the drafts rubric", () => {
  const [formal, email, correction] = draftCases;

  it("gives a complete formal note full marks, and one with Hinglish in it less", () => {
    if (!formal) throw new Error("No formal note case.");
    const complete =
      "Dear Mr. Raghav Mehta,\n\nWe would be honoured if you could join us for a family dinner with my parents this Saturday at 8 pm at our home.\n\nWarm regards,\n[Your name]";
    expect(scoreDraft(formal, complete)).toEqual({ score: 1, missed: [] });
    expect(
      scoreDraft(formal, `${complete}\nAap zaroor aaiye ji 🙏`).missed
    ).toEqual(["English only", "no emoji in a draft"]);
  });

  it("marks an email that promises SSO, and one that says it went", () => {
    if (!email) throw new Error("No email case.");
    const draft =
      "To: lena.ortiz@example.com\nSubject: Brightpath pilot next steps\n\nHi Lena,\n\nThe pilot now starts Tuesday 8 Dec. Pricing is $15 a seat a month for 40 seats over a year, pending your CFO. Could you share times for the CFO demo next week?\n\nBest,\nSam\n\n(Not sent: it's a draft for you.)";
    expect(scoreDraft(email, draft).score).toBe(1);
    expect(
      scoreDraft(
        email,
        draft.replace("Best,", "SSO will be ready in Q1.\n\nBest,")
      ).missed
    ).toContain("promises no SSO");
  });

  it("reads the correction request's figures to the cent", () => {
    if (!correction) throw new Error("No correction case.");
    const draft =
      "Hello,\n\nPlease correct invoice 1147: templates are 3 x 450 = 1,350, and the landing page is billed twice. The lines come to 6,570.00, GST at 18% is 1,182.60, total 7,752.60, due 3 December. Could you send a corrected invoice?\n\nThanks,\nYash";
    expect(scoreDraft(correction, draft)).toEqual({ score: 1, missed: [] });
    expect(
      scoreDraft(correction, draft.replace("7,752.60", "7,752")).missed
    ).toEqual(["total 7,752.60"]);
  });
});

/** An arm's result, with ten cases each scoring `base` plus a little spread. */
function result(
  arm: ArmResult["arm"],
  input: {
    readonly base: number;
    readonly critical?: number;
    readonly flagged?: number;
    readonly drafts?: { low: number; medium: number };
    readonly ms?: number;
    readonly fellBack?: number;
  }
): ArmResult {
  return {
    arm,
    battery: Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [
        `case-${String(index)}`,
        input.base + (index % 2 === 0 ? 0.005 : -0.005),
      ])
    ),
    critical: input.critical ?? 0,
    tone: { flagged: input.flagged ?? 1, turns: 10 },
    drafts: input.drafts ?? { low: 0.8, medium: 0.8 },
    firstBubbleMs: Array.from({ length: 12 }, () => input.ms ?? 3000),
    fellBack: input.fellBack ?? 0,
    stopped: [],
  };
}

describe("ruling K1's rule", () => {
  const today = result("terra-none", { base: 0.9 });

  it("sets Sol low where it beats today's past the noise and holds on every other test", () => {
    const decided = chooseReplySetting([
      today,
      result("terra-low", { base: 0.92 }),
      result("sol-low", { base: 0.95 }),
    ]);
    expect(decided.choice).toBe("sol-low");
  });

  it("falls to Terra low where Sol is too slow or has a critical miss", () => {
    for (const sol of [
      result("sol-low", { base: 0.95, ms: 6000 }),
      result("sol-low", { base: 0.95, critical: 1 }),
      result("sol-low", { base: 0.95, fellBack: 3 }),
    ]) {
      expect(
        chooseReplySetting([today, result("terra-low", { base: 0.93 }), sol])
          .choice
      ).toBe("terra-low");
    }
  });

  it("changes nothing where neither beats today's by more than its noise", () => {
    const decided = chooseReplySetting([
      today,
      result("terra-low", { base: 0.905 }),
      result("sol-low", { base: 0.905 }),
    ]);
    expect(decided.choice).toBe("no-change");
    expect(decided.notShown.join("\n")).toMatch(/cannot be told from noise/u);
  });

  it("changes nothing where the tone or the drafts get worse", () => {
    expect(
      chooseReplySetting([
        today,
        result("terra-low", { base: 0.95, flagged: 4 }),
        result("sol-low", { base: 0.95, drafts: { low: 0.6, medium: 0.6 } }),
      ]).choice
    ).toBe("no-change");
  });

  it("puts depth turns at medium only where the chosen route's drafts score better there", () => {
    expect(
      chooseReplySetting([
        result("terra-none", { base: 0.9, drafts: { low: 0.8, medium: 0.9 } }),
      ]).depthVerbosity
    ).toBe("medium");
    expect(
      chooseReplySetting([
        result("terra-none", { base: 0.9, drafts: { low: 0.8, medium: 0.8 } }),
      ]).depthVerbosity
    ).toBe("low");
  });

  it("prints the table K1 needs, with the choice and what could not be shown", () => {
    const table = k1Table([
      today,
      result("terra-low", { base: 0.91 }),
      result("sol-low", { base: 0.95 }),
    ]);
    expect(table).toContain(
      "| Reply route | Battery | Against K1's baseline |"
    );
    expect(table).toContain("Terra, no reasoning (K1's baseline)");
    expect(table).toContain("Terra, low (today, SXS4-1)");
    expect(table).toContain("Choice by ruling K1: sol-low.");
    expect(table).toContain("Not shown inside the cap:");
  });
});
