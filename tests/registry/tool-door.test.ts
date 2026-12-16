/**
 * Door 1 (`agent/lib/tools/define.ts`, decisions AGB-MRG-1 and PRG102) hands on the registry's own
 * `registeredTool`, re-exported and not wrapped. `local-registry/framed-sources` counts a
 * definition's `execute` there as handed what the model sent, as it counts the registry's own
 * (`toolDefiners`, the registry release's second merge with v0.33.20, decision PRG310), which holds
 * only while the door's `registeredTool` is that very function: this fails the day it is anything
 * else, a wrapper among them, so the rule's list is looked at again before a tool is read by it.
 */
import { describe, expect, it } from "vitest";

import { registeredTool as registryDefiner } from "@agent/lib/registry/define";
import { registeredTool as doorDefiner } from "@agent/lib/tools/define";

describe("the tool door's registeredTool (PRG310)", () => {
  it("is the registry's own, so its definitions' execute is handed what the model sent", () => {
    expect(doorDefiner).toBe(registryDefiner);
  });
});
