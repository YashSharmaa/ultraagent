/**
 * The shared adapter contract, against canned vendor bytes in the real format. How the adapter
 * behaves lives in tests/, against a real HTTP server.
 */
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { typesafeDefinition } from "./definition";
import { testQuestion } from "@tests/helpers/questions";

describeAdapterContract("typesafe", {
  definition: typesafeDefinition,
  env: { TYPESAFE_API_KEY: "contract-test-key" },
  expectedHost: "api.typesafe.ai",
  routeFor: () => ({ model: "jev-1.14.0" }),
  respond: () =>
    Response.json({
      model: "jev-1.14.0",
      answers: { q: { type: "noul", noul: 0.9 } },
      usage: { input_tokens: 10, output_tokens: 1 },
    }),
  exercise: async (port, ctl) => {
    await port.decide(
      {
        route: "triage",
        input: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        questions: [],
        oneJudgment: [
          testQuestion({ id: "q", kind: "predicate", prompt: "Is it?" }),
        ],
      },
      ctl
    );
  },
});
