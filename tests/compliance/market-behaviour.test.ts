/**
 * What section 13 keeps in config, and what follows from it. Each of these can be edited by
 * someone who is not reading the code, so each is held here against the real file.
 */
import { existsSync } from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { ageAssuranceNow } from "@core/compliance/blocks";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { reportingStateOf } from "@core/safety/crisis";
import { crisisStateKey, unknownCrisisState } from "@core/telemetry/crisis";
import {
  agentDisplayName,
  declineText,
  guardLinesFor,
  noticeText,
} from "@core/turn/entry";

function planeWith(changes: Readonly<Record<string, JsonValue>>) {
  const tree = Object.entries(changes).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  return validateControlPlane(tree);
}

const copy = controlPlane.copy;
const now = Date.parse("2026-11-10T12:00:00Z");

describe("the pages a person can be pointed to", () => {
  it.each(Object.entries(controlPlane.pages))(
    "%s has a page, which anyone can reach",
    async (_name, path) => {
      expect(existsSync(`app${path}/page.tsx`)).toBe(true);
      const { proxy } = await import("../../proxy");
      const answer = await proxy(new NextRequest(`https://agent.test${path}`));
      expect(answer.headers.get("x-middleware-next")).toBe("1");
    }
  );

  it("publishes the crisis protocol: what happens, to whom, and what is kept", () => {
    const words = [
      copy.crisisProtocol.heading,
      ...copy.crisisProtocol.body,
    ].join(" ");
    expect(words).toMatch(/pause/iu);
    expect(words).toMatch(/refer/iu);
    expect(words).toMatch(/again|repeat/iu);
    expect(words).toMatch(/count/iu);
    expect(words).toMatch(/harming themselves/iu);
    expect(words).toMatch(/eating disorder/iu);
    expect(words).toMatch(/harming someone else/iu);
    // What it cannot do is part of what it says it does.
    expect(words).toMatch(/can be missed/iu);
    expect(words).toMatch(/no person is alerted/iu);
  });

  it("bars clinic and health-plan use in the terms, and says health has its own page", () => {
    const terms = copy.terms.body.join(" ");
    expect(terms).toMatch(/clinic/iu);
    expect(terms).toMatch(/health plan/iu);
    expect(controlPlane.pages.healthPolicy).toBe("/trust/health");
    expect(copy.healthPolicy.body.join(" ")).toMatch(/consent|say yes|ask/iu);
  });
});

describe("what someone is told, whoever edits it", () => {
  it.each([
    "off",
    "waitlist",
    "hold",
    "beta",
    "channel_off",
    "unknown_country",
    "needs_evidence",
    "channel_lane",
    "age_minor",
    "age_blocked",
  ] as const)("a %s decline says what this is", (kind) => {
    expect(declineText(controlPlane, kind)).toMatch(/\bAI agent\b/u);
  });

  it("a referral cannot lose the name of the crisis service", () => {
    const result = planeWith({
      "copy.crisis.referral.self_harm": "Please talk to someone.",
    });
    expect(result.ok).toBe(false);
  });

  it.each([
    "Are you 18 or older?",
    "Are you an adult?",
    "Are you over 18?",
    "This is for adults. What year were you born?",
    "Are you old enough to use this?",
  ])("an age question that shows the answer is refused: %s", (question) => {
    expect(planeWith({ "copy.age.question": question }).ok).toBe(false);
  });

  it("the question as it stands is neutral", () => {
    expect(copy.age.question).not.toMatch(/\b18\b|adult|over|old enough/iu);
    expect(planeWith({}).ok).toBe(true);
  });

  it("has a true line for each thing the guard can take out", () => {
    const lines = guardLinesFor(controlPlane, "us");
    expect(lines.honest).toMatch(/\bAI\b/u);
    for (const line of [
      lines.noFeelings,
      lines.noRelationship,
      lines.noBackstory,
      lines.noLicence,
    ]) {
      expect(line).toMatch(/\bAI\b/u);
    }
  });

  it("names the contact and the bot with what it is, in words nothing can edit away", () => {
    expect(agentDisplayName(controlPlane)).toBe(
      `${controlPlane.product.name} (AI)`
    );
  });

  it("has the words a first message to someone else needs, in every market", () => {
    for (const market of Object.keys(controlPlane.markets)) {
      expect(noticeText(controlPlane, "thirdParty", market)).toContain(
        "{{user}}"
      );
      expect(noticeText(controlPlane, "thirdPartyNoName", market)).not.toBe("");
    }
  });
});

describe("counts of referrals, by state", () => {
  it.each([
    ["+12065550100", "us", "WA"],
    ["+15035550100", "us", "OR"],
    ["+12025550100", "us", undefined],
    ["+919812345678", "us", undefined],
    [undefined, "us", undefined],
  ])("%s in %s is %s", (phone, market, state) => {
    expect(reportingStateOf(controlPlane, market, phone)).toBe(state);
  });

  it("a state with a market of its own says that, whatever the number", () => {
    expect(
      crisisStateKey(reportingStateOf(controlPlane, "us-ny", "+12065550100"))
    ).toBe("NY");
    expect(
      crisisStateKey(reportingStateOf(controlPlane, "us", "+12065550100"))
    ).toBe("WA");
    expect(
      crisisStateKey(reportingStateOf(controlPlane, "us", "+12025550100"))
    ).toBe(unknownCrisisState);
  });
});

function controlIn(market: string) {
  return { market, signal: new AbortController().signal };
}

describe("how a market establishes age, on the gated port", () => {
  const stackIn = (market: string, extra: Record<string, JsonValue> = {}) => {
    const result = planeWith({
      [`markets.${market}.status`]: "internal",
      ...extra,
    });
    if (!result.ok) throw new Error(result.issues.join("\n"));
    return {
      plane: result.plane,
      stack: createComposition({
        file: result.plane,
        registry: adapterRegistry,
        readEnv: () => undefined,
        production: false,
        now: () => now,
      }).stackFor(market, { asDeployment: true }),
    };
  };
  it("anywhere with no rule, someone is asked in the thread, neutrally", async () => {
    const { stack } = stackIn("us");
    const usa = "us";
    await expect(
      stack.age.start({ legalAge: 18 }, controlIn(usa))
    ).resolves.toEqual({ kind: "ask", question: "birth_year" });
  });

  it("New York takes more than a word, so the vendor stub answers and fails closed", async () => {
    const newYork = "us-ny";
    const { plane, stack } = stackIn(newYork);
    const market = plane.markets[newYork];
    if (!market) throw new Error("No New York.");
    expect(ageAssuranceNow(market, now)).not.toBe("self_declare");
    await expect(
      stack.age.start({ legalAge: 18 }, controlIn(newYork))
    ).resolves.toEqual({ kind: "unavailable" });
    await expect(
      stack.age.read({ text: "1980", legalAge: 18, now }, controlIn(newYork))
    ).resolves.toEqual({ status: "unavailable" });
  });
});
