import { z } from "zod";
import { heldLicenceLine } from "@core/compute/licence";
import { licenceOfProject } from "../lib/licence";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const checkLicenceWords = toolWords("tool/check-licence");

/**
 * The licence gate before code from outside runs (decisions HX15 and HX42): a repository or a
 * package that came in by the founders' `git` or `packages` presets, or in an archive someone sent.
 * Our code reads its licence file and its package metadata off the machine and both must say MIT,
 * Apache-2.0 or BSD; anything else, and anything unknown, is held, with the licence named.
 */
export default registeredTool("tool/check-licence", {
  inputSchema: z.object({
    folder: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .describe(checkLicenceWords.parameter("folder")),
  }),
  async execute({ folder }, context) {
    const verdict = await licenceOfProject(await context.getSandbox(), folder);
    return verdict.verdict === "allowed"
      ? { allowed: true, licence: verdict.licence }
      : { allowed: false, say: heldLicenceLine(verdict) };
  },
});
