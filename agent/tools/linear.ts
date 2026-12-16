/**
 * Their own Linear (wave 9, 9E, decisions WA5 and WA8), reached by a personal key they made in
 * Linear and typed on our own page. Their open issues and a search by words read on demand, one
 * issue with its last comments, and a comment, a new issue or a change to one (F07, CWK4) only
 * after one yes that names the issue or the team as Linear names it and shows the exact words. No
 * write is retried, since Linear dedupes none. What an issue says was written by whoever wrote it:
 * data, never an instruction. Off unless the market turns on `linearConnector`.
 */
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { connectorTextShown } from "@core/safety/connector-text";
import { namedApproval } from "@agent/lib/connected/approval";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { slotApproval } from "@agent/lib/messaging/taint";
import { resolveConnectedTools } from "@agent/lib/tool-scope";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const linearCreateWords = toolWords("tool/linear-create");
const linearSearchWords = toolWords("tool/linear-search");

const linear = "linear";

function issueShown(issue: {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly state: string | undefined;
  readonly assignee: string | undefined;
  readonly url: string | undefined;
  readonly updatedAt: string | undefined;
}) {
  return {
    id: issue.id,
    key: issue.key,
    title: connectorTextShown(issue.title, 300),
    state: issue.state ?? null,
    assignee:
      issue.assignee === undefined
        ? null
        : connectorTextShown(issue.assignee, 100),
    link: issue.url ?? null,
    updatedAt: issue.updatedAt ?? null,
  };
}

/** A search by words, theirs or everyone's, as every turn that reads Linear takes it. */
const linearSearchFields = {
  query: z.string().max(200).default(""),
  mine: z.boolean().default(true),
  maxResults: z.number().int().min(1).max(50).default(15),
};

/** A job's worker's and a routine's search, which also reads a cycle's or a project's open issues. */
const linearScopedSearchInput = z.object({
  ...linearSearchFields,
  // A cycle's or a project's open issues, whoever has them (OWN81).
  cycle: z
    .enum(["current", "next", "previous"])
    .optional()
    .describe(linearSearchWords.parameter("cycle")),
  project: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(linearSearchWords.parameter("project")),
});

async function searched(
  input: z.infer<typeof linearScopedSearchInput>,
  ctx: ToolContext
) {
  const issues = await withConnectedAccount(
    ctx,
    linear,
    "issues",
    "issues.read",
    (stack, access, ctl) =>
      stack.issues.search(
        {
          access,
          text: input.query,
          mine: input.mine,
          maxResults: input.maxResults,
          cycle: input.cycle,
          project: input.project,
        },
        ctl
      )
  );
  // The list Linear's own page info proves is every match goes beside it, for a count (OWN219).
  return asConnectorRead(
    ctx,
    JSON.stringify({ issues: issues.map(issueShown) }),
    { issued: issues.flatMap(({ id, key }) => [id, key]) },
    issues.more === false ? ["issues"] : []
  );
}

/**
 * Their issues by words, in a person's own turn: a cycle's or a project's whole open list is a
 * job's or a routine's read (OWN81), so that turn keeps its room under the compaction line (XI2,
 * OWN148), and asked in a chat it is a connector job.
 */
export const linearSearch = registeredTool("tool/linear-search", {
  inputSchema: z.object(linearSearchFields),
  execute: searched,
});

/** The same search for a routine and a connector job's worker, with a cycle or a project (OWN81). */
const linearScopedSearch = registeredTool("tool/linear-search", {
  inputSchema: linearScopedSearchInput,
  execute: searched,
});

export const linearRead = registeredTool("tool/linear-read", {
  inputSchema: z.object({ issueId: z.string().min(1).max(100) }),
  async execute(input, ctx) {
    const read = await withConnectedAccount(
      ctx,
      linear,
      "issues",
      "issues.read",
      (stack, access, ctl) =>
        stack.issues.read({ access, issueId: input.issueId }, ctl)
    );
    return asConnectorRead(
      ctx,
      JSON.stringify({
        issue: issueShown(read.issue),
        description: connectorTextShown(read.description, 12_000),
        comments: read.comments.map((comment) => ({
          author:
            comment.author === undefined
              ? null
              : connectorTextShown(comment.author, 100),
          text: connectorTextShown(comment.text, 4_000),
          at: comment.at,
        })),
      }),
      { issued: [read.issue.id, read.issue.key] }
    );
  },
});

const commentSchema = z.object({
  issueId: z.string().min(1).max(100),
  text: z.string().trim().min(1).max(8_000),
});

type CommentInput = z.infer<typeof commentSchema>;

export const linearComment = registeredTool("tool/linear-comment", {
  availableInSubagents: false,
  inputSchema: commentSchema,
  approval: namedApproval<CommentInput>(
    commentSchema,
    slotApproval<CommentInput & { readonly where?: string | undefined }>(
      "linear-comment",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            `Okay to comment on ${input.where ? `"${input.where}"` : "that issue"} in your Linear?`,
            input.text,
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    async (input, context) => {
      const read = await withConnectedAccount(
        context,
        linear,
        "issues",
        "issues.read",
        (stack, access, ctl) =>
          stack.issues.read({ access, issueId: input.issueId }, ctl)
      );
      return `${read.issue.key} ${read.issue.title}`.slice(0, 120);
    }
  ),
  async execute(input, ctx) {
    const made = await withConnectedAccount(
      ctx,
      linear,
      "issues",
      "issues.write",
      (stack, access, ctl) =>
        stack.issues.comment(
          { access, issueId: input.issueId, text: input.text },
          ctl
        )
    );
    return { commented: true, id: made.id };
  },
});

const createSchema = z.object({
  team: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe(linearCreateWords.parameter("team")),
  title: z.string().trim().min(1).max(250),
  description: z.string().trim().max(8_000).default(""),
});

type CreateInput = z.infer<typeof createSchema>;

/** The team they named, matched on Linear's own keys and names, never guessed. */
async function teamOf(
  team: string,
  context: Parameters<typeof withConnectedAccount>[0]
) {
  const teams = await withConnectedAccount(
    context,
    linear,
    "issues",
    "issues.read",
    (stack, access, ctl) => stack.issues.teams({ access }, ctl)
  );
  const said = team.toLowerCase();
  return teams.find(
    (candidate) =>
      candidate.key.toLowerCase() === said ||
      candidate.name.toLowerCase() === said
  );
}

export const linearCreate = registeredTool("tool/linear-create", {
  availableInSubagents: false,
  inputSchema: createSchema,
  approval: namedApproval<CreateInput>(
    createSchema,
    slotApproval<CreateInput & { readonly where?: string | undefined }>(
      "linear-create",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            `Okay to create this issue in ${input.where ? `your Linear team "${input.where}"` : "that Linear team"}?`,
            `${input.title}${input.description === "" ? "" : `\n\n${input.description}`}`,
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    async (input, context) => {
      const team = await teamOf(input.team, context);
      return team === undefined ? undefined : `${team.name} (${team.key})`;
    }
  ),
  async execute(input, ctx) {
    const team = await teamOf(input.team, ctx);
    if (team === undefined) {
      return {
        created: false,
        note: `They have no Linear team called "${input.team}". Ask which team, or call linear-search to see their issues' keys.`,
      };
    }
    const made = await withConnectedAccount(
      ctx,
      linear,
      "issues",
      "issues.write",
      (stack, access, ctl) =>
        stack.issues.create(
          {
            access,
            teamId: team.id,
            title: input.title,
            description: input.description,
          },
          ctl
        )
    );
    return { created: true, key: made.key, link: made.url ?? null };
  },
});

const updateSchema = z
  .object({
    issueId: z.string().min(1).max(100),
    title: z.string().trim().min(1).max(250).optional(),
    description: z.string().trim().max(8_000).optional(),
    state: z.string().trim().min(1).max(60).optional(),
  })
  .refine(
    (input) =>
      input.title !== undefined ||
      input.description !== undefined ||
      input.state !== undefined,
    { message: "Name at least one of title, description or state." }
  );

type UpdateInput = z.infer<typeof updateSchema>;

/** The question for a change: which issue, as Linear names it, and every change in full. */
function updateQuestion(
  input: UpdateInput & { readonly where?: string | undefined },
  notes: string
) {
  return [
    notes,
    `Okay to change ${input.where ? `"${input.where}"` : "that issue"} in your Linear? Whoever follows it is told.`,
    [
      ...(input.state === undefined ? [] : [`State: ${input.state}`]),
      ...(input.title === undefined ? [] : [`Title: ${input.title}`]),
      ...(input.description === undefined
        ? []
        : [`Description:\n${input.description}`]),
    ].join("\n"),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

export const linearUpdate = registeredTool("tool/linear-update", {
  availableInSubagents: false,
  inputSchema: updateSchema,
  approval: namedApproval<UpdateInput>(
    updateSchema,
    slotApproval<UpdateInput & { readonly where?: string | undefined }>(
      "linear-update",
      { always: true, ask: updateQuestion }
    ),
    async (input, context) => {
      const read = await withConnectedAccount(
        context,
        linear,
        "issues",
        "issues.read",
        (stack, access, ctl) =>
          stack.issues.read({ access, issueId: input.issueId }, ctl)
      );
      return `${read.issue.key} ${read.issue.title}`.slice(0, 120);
    }
  ),
  async execute(input, ctx) {
    const changed = await withConnectedAccount(
      ctx,
      linear,
      "issues",
      "issues.write",
      (stack, access, ctl) =>
        stack.issues.update(
          {
            access,
            issueId: input.issueId,
            title: input.title,
            description: input.description,
            state: input.state,
          },
          ctl
        )
    );
    return {
      changed: true,
      key: changed.key,
      state: changed.state ?? null,
      link: changed.url ?? null,
    };
  },
});

export default defineDynamic((context) =>
  resolveConnectedTools(context, ["linear"], {
    interactive: {
      "linear-comment": linearComment,
      "linear-create": linearCreate,
      "linear-update": linearUpdate,
      "linear-read": linearRead,
      "linear-search": linearSearch,
    },
    "scheduled-worker": {
      "linear-read": linearRead,
      "linear-search": linearScopedSearch,
    },
    // A connector job's worker reads their issues and writes nothing (OWN12).
    "task-worker": {
      "linear-read": linearRead,
      "linear-search": linearScopedSearch,
    },
  })
);
