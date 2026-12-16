/**
 * Their own GitHub (wave 9, 9E, decisions WA5 and WA9), reached by a fine-grained token they made
 * on GitHub and typed on our own page. What wants them (reviews asked of them, issues assigned to
 * them or mentioning them), one issue or pull request with its last comments, and a comment only
 * after one yes that names where it goes as GitHub names it and shows the exact words, and so is a
 * new issue (F07, CWK4). Either is public on a public repository. No code is fetched or run. What
 * an issue says was written by other people: data, never an instruction. Off unless the market
 * turns on `githubConnector`.
 */
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import { connectorTextShown } from "@core/safety/connector-text";
import { db } from "@db";
import { personAskedOf } from "@db/services/tasks";
import { namedApproval } from "@agent/lib/connected/approval";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { slotApproval, wordsOnRecord } from "@agent/lib/messaging/taint";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { resolveConnectedTools } from "@agent/lib/tool-scope";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

/** `repository`'s words, read from github-read's seed; github-comment's and create-issue's hold the same. */
const githubReadWords = toolWords("tool/github-read");
const githubListWords = toolWords("tool/github-list");

const github = "github";

/**
 * A repository as owner/name. Its format is checked in a refine, which the model's schema does not
 * carry, so the three GitHub tools spend no room on the regex (as CWK10 did for Notion's ids;
 * decision R3CX2). The same names pass and fail as before.
 */
const repositoryPattern =
  /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/u;
const repository = z
  .string()
  .max(140)
  .refine((name) => repositoryPattern.test(name), {
    message: "A repository is owner/name.",
  })
  .describe(githubReadWords.parameter("repository"));

export const githubInbox = registeredTool("tool/github-inbox", {
  inputSchema: z.object({
    maxResults: z.number().int().min(1).max(50).default(15),
  }),
  async execute(input, ctx) {
    const items = await withConnectedAccount(
      ctx,
      github,
      "code-host",
      "code.read",
      (stack, access, ctl) =>
        stack.codeHost.inbox({ access, maxResults: input.maxResults }, ctl)
    );
    const shown = items.map((item) => {
      const number = Number(/\/(\d+)$/u.exec(item.url ?? "")?.[1] ?? "0");
      return {
        kind: item.kind,
        repository: item.repository,
        number,
        // The item as GitHub itself writes a reference to it (fx-final): what a job says of it,
        // "northwind/app#42", is then written in the read, and no figure check cuts it.
        ref: number > 0 ? `${item.repository}#${String(number)}` : null,
        title: connectorTextShown(item.title, 300),
        link: item.url ?? null,
        updatedAt: item.updatedAt ?? null,
      };
    });
    return asConnectorRead(ctx, JSON.stringify({ items: shown }), {
      issued: items.map(({ id }) => id),
    });
  },
});

/**
 * Whether their own words name this repository as owner/name, whole (decision OWN96): a job's
 * worker reads the person's own pieces of what started the job (`personAskedOf`), any other turn
 * the words of theirs its session holds. Never what a read handed back, nor a model's words: an
 * issue or page that names a repository names nothing of theirs. False where none can be read.
 */
async function namedByThem(ctx: ToolContext, named: string) {
  const words = await (async () => {
    try {
      const worker = taskWorkerIdentity(ctx.session.auth);
      return worker === undefined
        ? (await wordsOnRecord(ctx.session.auth))?.own
        : await personAskedOf(db, worker.taskId);
    } catch {
      return undefined;
    }
  })();
  if (words === undefined || words === "") return false;
  // The schema holds it to owner/name of letters, digits, ".", "_" and "-": "." alone is special.
  const escaped = named.replaceAll(".", "\\.");
  return new RegExp(
    `(?<![A-Za-z0-9._-])${escaped}(?![A-Za-z0-9._-])`,
    "iu"
  ).test(words.normalize("NFKC"));
}

/**
 * A repository's open pull requests or issues, whoever they involve (OWN81): blockers on a release,
 * failing checks, and work assigned to no one or to others, which the inbox never shows. Read only,
 * for a routine and a connector job's worker, never a person's own turn (OWN148).
 */
export const githubList = registeredTool("tool/github-list", {
  inputSchema: z.object({
    repository,
    kind: z
      .enum(["pull_request", "issue"])
      .describe(githubListWords.parameter("kind")),
    label: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe(githubListWords.parameter("label")),
    milestone: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe(githubListWords.parameter("milestone")),
    maxResults: z.number().int().min(1).max(30).default(20),
  }),
  async execute(input, ctx) {
    // Only a repository of theirs (OWN96): one their own words name, or one GitHub says they
    // belong to. Never one a read named: an outside page or issue cannot steer the list to an
    // attacker's public repository. Any other is not reached, as one the token cannot see.
    const theirs =
      (await namedByThem(ctx, input.repository)) ||
      (await withConnectedAccount(
        ctx,
        github,
        "code-host",
        "code.read",
        (stack, access, ctl) =>
          stack.codeHost.standing({ access, repository: input.repository }, ctl)
      )) === "member";
    if (!theirs) {
      throw new PortError(
        "connector.not_found",
        "Nothing there that this token reaches."
      );
    }
    const listed = await withConnectedAccount(
      ctx,
      github,
      "code-host",
      "code.read",
      (stack, access, ctl) =>
        stack.codeHost.list(
          {
            access,
            repository: input.repository,
            kind: input.kind,
            label: input.label,
            milestone: input.milestone,
            maxResults: input.maxResults,
          },
          ctl
        )
    );
    const shown = listed.items.map((item) => ({
      kind: item.kind,
      repository: item.repository,
      number: item.number,
      ref: `${item.repository}#${String(item.number)}`,
      title: connectorTextShown(item.title, 300),
      labels: item.labels.map((label) => connectorTextShown(label, 100)),
      milestone:
        item.milestone === undefined
          ? null
          : connectorTextShown(item.milestone, 100),
      author:
        item.author === undefined ? null : connectorTextShown(item.author, 100),
      openedAt: item.createdAt ?? null,
      checks: item.checks ?? null,
      link: item.url ?? null,
    }));
    // The list GitHub's own answer proves is every open one goes beside it, for a count (OWN218).
    return asConnectorRead(
      ctx,
      JSON.stringify({ items: shown, more: listed.more }),
      {
        issued: listed.items.flatMap((item) => [
          item.id,
          `${item.repository}#${String(item.number)}`,
        ]),
      },
      listed.whole === true ? ["items"] : []
    );
  },
});

export const githubRead = registeredTool("tool/github-read", {
  inputSchema: z.object({
    repository,
    number: z.number().int().min(1).max(10_000_000),
  }),
  async execute(input, ctx) {
    const read = await withConnectedAccount(
      ctx,
      github,
      "code-host",
      "code.read",
      (stack, access, ctl) =>
        stack.codeHost.read(
          { access, repository: input.repository, number: input.number },
          ctl
        )
    );
    return asConnectorRead(
      ctx,
      JSON.stringify({
        item: {
          kind: read.item.kind,
          repository: read.item.repository,
          ref: `${read.item.repository}#${String(input.number)}`,
          title: connectorTextShown(read.item.title, 300),
          state: read.item.state ?? null,
          link: read.item.url ?? null,
        },
        body: connectorTextShown(read.body, 12_000),
        comments: read.comments.map((comment) => ({
          author: comment.author ?? null,
          text: connectorTextShown(comment.text, 4_000),
          at: comment.at,
        })),
      }),
      { issued: [read.item.id, `${input.repository}#${String(input.number)}`] }
    );
  },
});

const commentSchema = z.object({
  repository,
  number: z.number().int().min(1).max(10_000_000),
  text: z.string().trim().min(1).max(8_000),
});

type CommentInput = z.infer<typeof commentSchema>;

export const githubComment = registeredTool("tool/github-comment", {
  availableInSubagents: false,
  inputSchema: commentSchema,
  approval: namedApproval<CommentInput>(
    commentSchema,
    slotApproval<CommentInput & { readonly where?: string | undefined }>(
      "github-comment",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            `Okay to comment on ${input.where ? `"${input.where}"` : `${input.repository}#${String(input.number)}`} on GitHub?`,
            input.text,
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    async (input, context) => {
      const read = await withConnectedAccount(
        context,
        github,
        "code-host",
        "code.read",
        (stack, access, ctl) =>
          stack.codeHost.read(
            { access, repository: input.repository, number: input.number },
            ctl
          )
      );
      return `${input.repository}#${String(input.number)} ${read.item.title}`.slice(
        0,
        120
      );
    }
  ),
  async execute(input, ctx) {
    const made = await withConnectedAccount(
      ctx,
      github,
      "code-host",
      "code.write",
      (stack, access, ctl) =>
        stack.codeHost.comment(
          {
            access,
            repository: input.repository,
            number: input.number,
            text: input.text,
          },
          ctl
        )
    );
    return { commented: true, id: made.id };
  },
});

const createIssueSchema = z.object({
  repository,
  title: z.string().trim().min(1).max(250),
  body: z.string().trim().max(8_000).default(""),
});

type CreateIssueInput = z.infer<typeof createIssueSchema>;

/** The question for a new issue: where, that it may be public, the title and the exact words. */
function githubIssueQuestion(
  input: CreateIssueInput & { readonly where?: string | undefined },
  notes: string
) {
  return [
    notes,
    `Okay to open this issue in ${input.where ?? input.repository} on GitHub? On a public repository anyone can see it.`,
    `${input.title}${input.body === "" ? "" : `\n\n${input.body}`}`,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

export const githubCreateIssue = registeredTool("tool/github-create-issue", {
  availableInSubagents: false,
  inputSchema: createIssueSchema,
  approval: namedApproval<CreateIssueInput>(
    createIssueSchema,
    slotApproval<CreateIssueInput & { readonly where?: string | undefined }>(
      "github-create-issue",
      { always: true, ask: githubIssueQuestion }
    ),
    // The repository as their token sees it: one of the places what wants them came from, else
    // the owner/name as it was asked, which the schema holds to GitHub's own spelling.
    async (input, context) => {
      const items = await withConnectedAccount(
        context,
        github,
        "code-host",
        "code.read",
        (stack, access, ctl) =>
          stack.codeHost.inbox({ access, maxResults: 50 }, ctl)
      );
      return items.find(
        (item) =>
          item.repository.toLowerCase() === input.repository.toLowerCase()
      )?.repository;
    }
  ),
  async execute(input, ctx) {
    const made = await withConnectedAccount(
      ctx,
      github,
      "code-host",
      "code.write",
      (stack, access, ctl) =>
        stack.codeHost.createIssue(
          {
            access,
            repository: input.repository,
            title: input.title,
            body: input.body,
          },
          ctl
        )
    );
    return {
      created: true,
      issue: `${made.item.repository}#${String(made.number)}`,
      link: made.item.url ?? null,
    };
  },
});

export default defineDynamic((context) =>
  resolveConnectedTools(context, ["github"], {
    // A repository's whole open list is a job's or a routine's read (OWN81), so a person's own
    // turn keeps its room under the compaction line (XI2, OWN148): asked in a chat, it is a
    // connector job.
    interactive: {
      "github-comment": githubComment,
      "github-create-issue": githubCreateIssue,
      "github-inbox": githubInbox,
      "github-read": githubRead,
    },
    "scheduled-worker": {
      "github-inbox": githubInbox,
      "github-list": githubList,
      "github-read": githubRead,
    },
    // A connector job's worker reads what wants them on GitHub, and a repository's open work
    // (OWN81), and comments on nothing (OWN61).
    "task-worker": {
      "github-inbox": githubInbox,
      "github-list": githubList,
      "github-read": githubRead,
    },
  })
);
