/**
 * The code agent's `keep_recipe` (workspace round, HX-F; decision HX80): the code that just did a
 * job, kept as a draft recipe for the person, read off the job's own machine by our code, never
 * typed again by a model. The draft is bound to the conversation our code wrote on the job's task
 * row (S-LEAK-5), waits a day, and becomes a recipe only on the person's yes in their chat to the
 * words code builds from it (`recipes-save`, S-ACT-2). Mounted in the code agent by its owner as
 * `agent/subagents/code-agent/tools/keep_recipe.ts`.
 */
import { z } from "zod";
import { recipeWords } from "@core/compute/copy";
import {
  checkRecipe,
  figureUnits,
  recipeInputSchema,
  recipeLimits,
  recipeReadBack,
  recipeRuntimes,
} from "@core/compute/recipes";
import { db } from "@db";
import { keepRecipeDraft } from "@db/services/code-recipes";
import { readTask } from "@db/services/tasks";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const keepRecipeWords = toolWords("tool/keep-recipe");

const relativePath = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe(keepRecipeWords.parameter("files.items"));

const inputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe(keepRecipeWords.parameter("name")),
  runtime: z.enum(recipeRuntimes),
  folder: z
    .string()
    .trim()
    .max(200)
    .default("/workspace")
    .describe(keepRecipeWords.parameter("folder")),
  entry: relativePath.describe(keepRecipeWords.parameter("entry")),
  files: z
    .array(relativePath)
    .min(1)
    .max(recipeLimits.files)
    .describe(keepRecipeWords.parameter("files")),
  inputs: z
    .array(recipeInputSchema)
    .max(recipeLimits.inputs)
    .default([])
    .describe(keepRecipeWords.parameter("inputs")),
  figures: z
    .array(
      z.object({
        name: z.string().describe(keepRecipeWords.parameter("figures.name")),
        label: z.string().describe(keepRecipeWords.parameter("figures.label")),
        unit: z.enum(figureUnits),
        currency: z
          .string()
          .optional()
          .describe(keepRecipeWords.parameter("figures.currency")),
      })
    )
    .max(recipeLimits.figures)
    .default([]),
  made: z
    .array(z.object({ path: z.string(), title: z.string() }))
    .max(recipeLimits.madeFiles)
    .default([])
    .describe(keepRecipeWords.parameter("made")),
  page: z
    .object({ path: z.string(), title: z.string() })
    .optional()
    .describe(keepRecipeWords.parameter("page")),
  wallSeconds: z
    .number()
    .int()
    .min(5)
    .max(recipeLimits.maxWallSeconds)
    .optional(),
});

/** A folder under `/workspace`, with no way out of it. */
function folderOf(folder: string) {
  const trimmed = folder.replace(/\/+$/u, "");
  if (trimmed !== "/workspace" && !trimmed.startsWith("/workspace/"))
    return undefined;
  if (trimmed.split("/").includes("..")) return undefined;
  return trimmed;
}

export default registeredTool("tool/keep-recipe", {
  inputSchema,
  async execute(input, context) {
    const identity = taskWorkerIdentity(context.session.auth);
    if (!identity) {
      return {
        kept: false,
        note: "A recipe is kept from a code job's own machine.",
      };
    }
    const task = await readTask(db, identity.taskId);
    if (!task) return { kept: false, note: "This job is gone." };
    const folder = folderOf(input.folder);
    if (folder === undefined) {
      return {
        kept: false,
        note: "The folder must be /workspace or under it.",
      };
    }
    const sandbox = await context.getSandbox();
    const files: { path: string; text: string }[] = [];
    for (const path of new Set(input.files)) {
      if (path.split("/").includes("..") || path.startsWith("/")) {
        return { kept: false, note: `${path} is not a path under the folder.` };
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- One file at a time, each checked.
      const text = await sandbox.readTextFile({ path: `${folder}/${path}` });
      if (text === null)
        return { kept: false, note: `There is no ${path} in ${folder}.` };
      if (text.length > recipeLimits.fileBytes) {
        return { kept: false, note: `${path} is larger than a recipe keeps.` };
      }
      files.push({ path, text });
    }
    const checked = checkRecipe({
      spec: {
        name: input.name,
        runtime: input.runtime,
        entry: input.entry,
        inputs: input.inputs,
        figures: input.figures,
        made: input.made,
        page: input.page,
        wallSeconds: input.wallSeconds,
      },
      files,
    });
    if (!checked.ok) {
      return {
        kept: false,
        problems: checked.problems.map((problem) => problem.line),
        note: "Nothing was kept. Fix these and call keep_recipe again.",
      };
    }
    const draft = await keepRecipeDraft(db, {
      conversationId: task.conversationId,
      userId: task.userId,
      market: task.market,
      subjectHash: task.subjectHash,
      taskId: task.id,
      spec: checked.spec,
      files: checked.files,
      now: Date.now(),
    });
    if (!draft)
      return { kept: false, note: "The draft could not be kept just now." };
    return {
      kept: true,
      draft: draft.name,
      readBack: recipeReadBack(checked.spec, recipeWords()),
      note: "A draft is waiting for their yes in the chat. Say only that, in a few words.",
    };
  },
});
