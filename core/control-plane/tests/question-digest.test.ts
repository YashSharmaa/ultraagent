/**
 * A triage pass speaks for the questions it was taken on (decision RT2). AB3 added an option to the
 * route question and kept the pass from the day before, which a run again would have failed; the
 * doctor now reads a triage pass on other questions, or on none recorded, as no pass.
 */
import { describe, expect, it } from "vitest";
import { runDoctor } from "@core/control-plane/doctor";
import type { DoctorFinding } from "@core/control-plane/doctor";
import {
  deployedTriageQuestions,
  triageQuestionsDigest,
} from "@core/control-plane/question-digest";
import {
  routeEvalOnOtherQuestions,
  routeEvalPassed,
} from "@core/control-plane/route-evals";
import type { ControlPlaneInput } from "@core/control-plane/types";
import { digestOf } from "@core/control-plane/version";
import { testPlane, testWorld } from "@tests/helpers/control-plane";
import { seedPrompts } from "@tests/helpers/prompts";

const healthy = { rejected: [], shadowedEnvPaths: [] };

function live(edit?: (input: ControlPlaneInput) => void) {
  return testPlane((input) => {
    const us = input.markets.us;
    if (us) us.status = "live";
    edit?.(input);
  });
}

const triageFindings = (plane: ReturnType<typeof testPlane>) =>
  runDoctor(testWorld(plane), healthy).findings.filter(
    (finding: DoctorFinding) =>
      finding.market === "us" &&
      finding.code === "market.route_not_evaluated" &&
      finding.detail.includes('"triage"')
  );

const triageRecords =
  (questions: string | undefined) => (input: ControlPlaneInput) => {
    for (const record of input.routeEvals ?? []) {
      if (record.route !== "triage") continue;
      if (questions === undefined) delete record.questions;
      else record.questions = questions;
    }
  };

describe("a triage pass and its questions", () => {
  it("holds on the questions triage asks now", () => {
    expect(triageFindings(live())).toEqual([]);
  });

  it("is no pass on other questions, as AB3's was, and the doctor says why", () => {
    const [found] = triageFindings(live(triageRecords("tq-0000000000000000")));
    expect(found?.severity).toBe("error");
    expect(found?.detail).toContain("on other questions than triage asks now");
    expect(found?.detail).toContain("pnpm eval:route");
  });

  it("is no pass with no questions recorded, as every pass before this was", () => {
    expect(triageFindings(live(triageRecords(undefined)))).not.toEqual([]);
  });

  it("asks nothing of the other routes, which are a prompt and a model", () => {
    for (const route of ["reply", "coordinator", "deep"] as const) {
      const record = { route, passed: 3, total: 3 };
      expect(routeEvalOnOtherQuestions(record)).toBe(false);
      expect(routeEvalPassed(record)).toBe(true);
    }
    expect(routeEvalPassed({ route: "triage", passed: 3, total: 3 })).toBe(
      false
    );
    expect(
      routeEvalPassed({
        route: "triage",
        passed: 3,
        total: 3,
        questions: triageQuestionsDigest(seedPrompts),
      })
    ).toBe(true);
    expect(
      routeEvalPassed({
        route: "triage",
        passed: 1,
        total: 3,
        questions: triageQuestionsDigest(seedPrompts),
      })
    ).toBe(false);
  });

  it("is read from the registry's view, and the deployed label is the seeds' own (PRG38)", () => {
    // A config check has no view, so it reads a pass against the deployed label: the seeds' own,
    // which this holds, so a seed's word cannot change without the label changing with it.
    expect(triageQuestionsDigest(seedPrompts)).toBe(deployedTriageQuestions);
    // Recorded from the code-era questions before they moved (tests/registry/golden,
    // "tq-c8b11e8c858ca4cd"), and since RPL7 (the threat question asks about hurting someone,
    // threats, stalking, blackmail or abuse and not a lie or a made-up document; measured on both
    // triage models on 2026-12-03) "tq-e3816c1a1d314b4e", and since RPL20 (the threat question and
    // the combined danger question ask about neglecting someone in their care; measured on both
    // triage models on 2026-12-03) "tq-b628691976cb7264", and since CIS9 (the quick crisis set asks
    // the last-goodbye question beside the self-harm one, whose words are unchanged; measured on
    // `safety/danger-quick` and `safety/last-goodbye` on Jev on 2026-12-09, the route evals owed)
    // this.
    expect(deployedTriageQuestions).toBe("tq-b55bd05378dd1a43");
  });

  it("is a label that moves with any change to what it covers, and not with key order", () => {
    expect(triageQuestionsDigest(seedPrompts)).toMatch(/^tq-[0-9a-f]{16}$/u);
    expect(triageQuestionsDigest(seedPrompts)).toBe(
      triageQuestionsDigest(seedPrompts)
    );
    const options = ["chat", "tools", "work"];
    expect(digestOf({ options })).not.toBe(
      digestOf({ options: [...options, "not_a_real_request"] })
    );
    expect(digestOf({ a: 1, b: { c: 2, d: 3 } })).toBe(
      digestOf({ b: { d: 3, c: 2 }, a: 1 })
    );
  });
});
