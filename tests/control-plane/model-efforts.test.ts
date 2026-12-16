/**
 * Every route on an OpenAI model asks for a reasoning effort that model takes, on its fallbacks and
 * its escalation too (decision EQ77). The openai-best stack put GPT-6.1 Sol on `reply` at `none`,
 * which Sol refuses outright, so every reply on it failed, and nothing caught it before a live run
 * did. Azure serves the same models by the same names, so its tables are held to the same list.
 */
import { describe, expect, it } from "vitest";
import {
  checkOpenaiRoute,
  effortFor,
  effortsOf,
} from "@adapters/llm/openai/efforts";
import {
  azureAuRoutes,
  azureEuRoutes,
  openaiBestRoutes,
  openaiRoutes,
} from "@config/models";

const tables = {
  openaiRoutes,
  openaiBestRoutes,
  azureEuRoutes,
  azureAuRoutes,
};

describe("an effort each model takes (EQ77)", () => {
  it.each(Object.entries(tables))(
    "%s asks every model on every route for an effort it takes",
    (_name, table) => {
      const issues = Object.entries(table).flatMap(([route, spec]) =>
        spec.model === "gpt-transcribe"
          ? []
          : checkOpenaiRoute(spec).map(
              (issue) => `${route}: ${issue.modelId} ${issue.kind}`
            )
      );
      expect(issues).toEqual([]);
    }
  );

  it.each(Object.entries(tables))(
    "%s names only models whose efforts are known, so none is sent unchecked",
    (_name, table) => {
      const unknown = Object.values(table).flatMap((spec) =>
        [spec.model, ...(spec.fallbacks ?? []), spec.escalateTo ?? []]
          .flat()
          .filter(
            (model) =>
              model !== "gpt-transcribe" && effortsOf(model) === undefined
          )
      );
      expect(unknown).toEqual([]);
    }
  );

  it("takes Sol up to low from none, and leaves an effort a model takes alone", () => {
    expect(effortFor("gpt-6.1-sol", "none")).toBe("low");
    expect(effortFor("gpt-6.1-sol", "low")).toBe("low");
    expect(effortFor("gpt-6.1-terra", "none")).toBe("none");
    expect(effortFor("gpt-5.5", "max")).toBe("xhigh");
    expect(effortFor("a-model-nobody-listed", "none")).toBe("none");
    expect(
      checkOpenaiRoute({ model: "gpt-6.1-sol", reasoning: "none" })
    ).toEqual([
      {
        kind: "degraded",
        modelId: "gpt-6.1-sol",
        setting: "reasoning",
        asked: "none",
        sent: "low",
      },
    ]);
  });
});
