/**
 * `eve build` reads every authored module by first bundling it into one module, with rolldown and
 * code splitting off, and refuses a bundle of more than one: "Expected one bundled authored
 * module" (SXR34). v0.33.19's gate found agent/agent.ts bundling into two. The Outlook merge's
 * reconnect wake (OLK28) loaded the monitors' sweep, when asked, from
 * `agent/lib/apps/connection/connect.ts`, which the root agent imports through the connect desk.
 * The Google client's own load of its reconnect line reaches that file too, and with both loads in
 * the root agent's files, rolldown put the 46 files only they reach in a chunk of their own. The
 * same load in `agent/lib/messaging/link-codes.ts` built, because no file of the root agent's
 * imports that one.
 *
 * `pnpm check:eve-build` finds this in minutes, at a release. This is the same bundle, made by the
 * function eve's compiler calls, in seconds, so the round that adds such a load finds it.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import rootAgent from "@agent/agent";
// eve's own loader (eve 1.0.0-rc.8): `eve build` bundles each authored module with this function.
import { bundleAuthoredModuleCode } from "../../node_modules/eve/dist/src/internal/authored-module-loader.js";

describe("the root agent, bundled as eve build reads it (SXR34)", () => {
  it("is one authored module, with the packages it keeps outside", async () => {
    const root = process.cwd();
    const code = await bundleAuthoredModuleCode(join(root, "agent/agent.ts"), {
      appRoot: root,
      externalDependencies: rootAgent.build.externalDependencies,
    });
    // One module, ending in the agent as its default export.
    expect(code).toMatch(/export \{ \w+ as default \};\s*$/);
  }, 120_000);
});
