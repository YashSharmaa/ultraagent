/**
 * Every model-facing tool has a family and a value flag before it ships (decision OV9, join J7):
 * a tool nobody classed would count as nothing on anyone's card.
 */
import { describe, expect, it } from "vitest";
import { tools } from "@config/tools";
import { usageTools } from "@config/usage";
import { usageToolOf } from "@core/control-plane/usage";

describe("usage families", () => {
  it("class every tool in the tools table", () => {
    const unclassed = Object.keys(tools).filter(
      (tool) => usageToolOf(usageTools, tool) === undefined
    );
    expect(unclassed).toEqual([]);
  });

  it("name no tool the tools table does not have", () => {
    const listed = Object.keys(tools);
    const stale = Object.keys(usageTools).filter(
      (tool) => !listed.includes(tool)
    );
    expect(stale).toEqual([]);
  });

  it("never count leaving as a job done", () => {
    expect(usageToolOf(usageTools, "delete_everything")?.value).toBe(false);
    expect(usageToolOf(usageTools, "time_at")?.value).toBe(false);
    expect(usageToolOf(usageTools, "run_code")).toEqual({
      family: "code",
      value: true,
    });
    expect(usageToolOf(usageTools, "eve__task_wait")?.family).toBe("tasks");
  });
});
