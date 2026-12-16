/**
 * Their own Google Tasks (wave 9, 9E, decision WA6): their lists and tasks read on demand, and a
 * task added, ticked off or opened again on their word, as "add it to my list" asks. Nobody else
 * sees their lists, so those are theirs to undo; a deletion asks first, naming the task as Google
 * has it. The `tasks` scope waits on the founders adding it in Google's console (WA2), and until
 * then every call says so plainly.
 *
 * These are their own lists at Google, not our reminders: "remind me" is still `schedules-create`.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import type { ConnectorAbility } from "@core/ports/connector";
import { connectorTextShown } from "@core/safety/connector-text";
import { namedApproval } from "@agent/lib/connected/approval";
import { accountField, onAccount } from "@agent/lib/google-workspace/accounts";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { slotApproval } from "@agent/lib/messaging/taint";
import {
  askableTools,
  resolveConnectedTools,
  unaskableAbilities,
} from "@agent/lib/tool-scope";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const googleTasksAddWords = toolWords("tool/google-tasks-add");

const google = "google";
const dayPattern = /^\d{4}-\d{2}-\d{2}$/u;

export const googleTasksList = registeredTool("tool/google-tasks-list", {
  inputSchema: z.object({
    listId: z.string().min(1).max(200).optional(),
    includeDone: z.boolean().default(false),
    maxResults: z.number().int().min(1).max(100).default(30),
    account: accountField,
  }),
  async execute(input, ctx) {
    const read = await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "tasks",
        "tasks.read",
        async (stack, access, ctl) => ({
          lists: await stack.tasks.lists({ access }, ctl),
          tasks: await stack.tasks.tasks(
            {
              access,
              listId: input.listId,
              includeDone: input.includeDone,
              maxResults: input.maxResults,
            },
            ctl
          ),
        })
      )
    );
    const shown = {
      lists: read.lists.map((list) => ({
        id: list.id,
        title: connectorTextShown(list.title, 200),
      })),
      tasks: read.tasks.map((task) => ({
        id: task.id,
        listId: task.listId,
        title: connectorTextShown(task.title, 300),
        notes:
          task.notes === undefined
            ? null
            : connectorTextShown(task.notes, 1_000),
        due: task.due ?? null,
        done: task.status === "done",
      })),
    };
    return asConnectorRead(ctx, JSON.stringify(shown), {
      issued: [
        ...read.lists.map(({ id }) => id),
        ...read.tasks.map(({ id }) => id),
      ],
    });
  },
});

const addSchema = z.object({
  title: z.string().trim().min(1).max(500),
  notes: z.string().trim().max(2_000).optional(),
  due: z
    .string()
    .regex(dayPattern)
    .optional()
    .describe(googleTasksAddWords.parameter("due")),
  listId: z.string().min(1).max(200).optional(),
  account: accountField,
});

type AddInput = z.infer<typeof addSchema>;

export const googleTasksAdd = registeredTool("tool/google-tasks-add", {
  availableInSubagents: false,
  inputSchema: addSchema,
  // Their own list, which only they see: it asks only where the words did not come from them.
  approval: slotApproval<AddInput>("google-tasks-add", {
    ask: (input, notes) =>
      `Okay to add "${input.title}"${input.due ? ` (due ${input.due})` : ""} to your Google Tasks? ${notes}`.trim(),
    reach: () => "back_to_them",
  }),
  async execute(input, ctx) {
    const task = await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "tasks",
        "tasks.write",
        (stack, access, ctl) =>
          stack.tasks.add(
            {
              access,
              listId: input.listId,
              title: input.title,
              notes: input.notes,
              due: input.due,
            },
            ctl
          )
      )
    );
    return {
      added: true,
      id: task.id,
      due: task.due ?? null,
      note: "Added to their Google Tasks. Say so in a few words.",
    };
  },
});

const doneSchema = z.object({
  taskId: z.string().min(1).max(200),
  listId: z.string().min(1).max(200).optional(),
  done: z.boolean().default(true),
  account: accountField,
});

type DoneInput = z.infer<typeof doneSchema>;

export const googleTasksDone = registeredTool("tool/google-tasks-done", {
  availableInSubagents: false,
  inputSchema: doneSchema,
  approval: slotApproval<DoneInput>("google-tasks-done", {
    ask: (input, notes) =>
      `Okay to ${input.done ? "tick off" : "open again"} that task in your Google Tasks? ${notes}`.trim(),
    theirVerb: () => /\b(?:done|did|finished|tick|check|complete|cross)/iu,
  }),
  async execute(input, ctx) {
    const task = await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "tasks",
        "tasks.write",
        (stack, access, ctl) =>
          stack.tasks.setDone(
            {
              access,
              listId: input.listId,
              taskId: input.taskId,
              done: input.done,
            },
            ctl
          )
      )
    );
    return { done: task.status === "done" };
  },
});

const removeSchema = z.object({
  taskId: z.string().min(1).max(200),
  listId: z.string().min(1).max(200).optional(),
  account: accountField,
});

type RemoveInput = z.infer<typeof removeSchema>;

export const googleTasksDelete = registeredTool("tool/google-tasks-delete", {
  availableInSubagents: false,
  inputSchema: removeSchema,
  approval: namedApproval<RemoveInput>(
    removeSchema,
    slotApproval<RemoveInput & { readonly where?: string | undefined }>(
      "google-tasks-delete",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            `Okay to delete ${input.where ? `"${input.where}"` : "that task"} from your Google Tasks?`,
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    async (input, context) => {
      const tasks = await onAccount(input.account, () =>
        withConnectedAccount(
          context,
          google,
          "tasks",
          "tasks.read",
          (stack, access, ctl) =>
            stack.tasks.tasks(
              {
                access,
                listId: input.listId,
                includeDone: true,
                maxResults: 100,
              },
              ctl
            )
        )
      );
      return tasks
        .find((task) => task.id === input.taskId)
        ?.title.slice(0, 120);
    }
  ),
  async execute(input, ctx) {
    await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "tasks",
        "tasks.write",
        (stack, access, ctl) =>
          stack.tasks.remove(
            { access, listId: input.listId, taskId: input.taskId },
            ctl
          )
      )
    );
    return { deleted: true };
  },
});

/** What each tool needs our client to be able to ask Google for (`tasks`, WA2). */
const abilityOf = {
  "google-tasks-add": "tasks.write",
  "google-tasks-delete": "tasks.write",
  "google-tasks-done": "tasks.write",
  "google-tasks-list": "tasks.read",
} satisfies Readonly<Record<string, ConnectorAbility>>;

/**
 * Off for everyone while `tasks` cannot be asked for, since every call would only say so, and back
 * by itself once the founders add it (TOOL-OFFER.a); in a chat, only with Google connected
 * (TOOL-OFFER.b).
 */
export default defineDynamic(async (context) => {
  const unaskable = await unaskableAbilities(context, google);
  return resolveConnectedTools(context, [google], {
    interactive: askableTools(
      {
        "google-tasks-add": googleTasksAdd,
        "google-tasks-delete": googleTasksDelete,
        "google-tasks-done": googleTasksDone,
        "google-tasks-list": googleTasksList,
      },
      abilityOf,
      unaskable
    ),
    "scheduled-worker": askableTools(
      { "google-tasks-list": googleTasksList },
      abilityOf,
      unaskable
    ),
  });
});
