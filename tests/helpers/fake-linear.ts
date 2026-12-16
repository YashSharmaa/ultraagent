/**
 * Linear's GraphQL API in its own wire format, in memory, so the real adapters parse real bytes
 * (wave 9, 9E). One endpoint, `POST /graphql`, answering by `operationName` the nine operations
 * our adapters send (`Viewer`, `Teams`, `MyIssues`, `SearchIssues`, `Issue`, `CommentCreate`,
 * `IssueCreate`, and F07's `IssueStates` and `IssueUpdate`), with their variables read as Linear
 * reads them. A personal key goes as
 * `Authorization: <key>` with no `Bearer`; a wrong one gets Linear's 400 with
 * `AUTHENTICATION_ERROR`, and a key planted as read-only gets `FORBIDDEN` on a write. Nothing here
 * reaches Linear.
 */
import { z } from "zod";

const requestSchema = z.looseObject({
  operationName: z.string().default(""),
  variables: z
    .looseObject({
      first: z.number().int().optional(),
      term: z.string().optional(),
      id: z.string().optional(),
      filter: z.unknown().optional(),
      input: z
        .looseObject({
          issueId: z.string().optional(),
          body: z.string().optional(),
          teamId: z.string().optional(),
          title: z.string().optional(),
          description: z.string().optional(),
          stateId: z.string().optional(),
        })
        .optional(),
    })
    .default({}),
});

type LinearInput = NonNullable<
  z.infer<typeof requestSchema>["variables"]["input"]
>;

export interface FakeLinearIssue {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly state: string;
  readonly stateType:
    | "started"
    | "unstarted"
    | "completed"
    | "canceled"
    | "backlog";
  readonly assignee?: string;
  readonly mine: boolean;
  /** Its cycle and project, for a cycle's or a project's issues (OWN81). */
  readonly cycle?: "current" | "next" | "previous";
  readonly project?: string;
  readonly description?: string;
  readonly comments: { body: string; createdAt: string; user: string }[];
  readonly updatedAt: string;
}

export interface FakeLinearWrite {
  readonly operation: string;
  readonly input: LinearInput;
}

function graphError(status: number, code: string, message: string) {
  return Response.json(
    { errors: [{ message, extensions: { code, type: code.toLowerCase() } }] },
    { status }
  );
}

export class FakeLinear {
  readonly hits: string[] = [];
  readonly writes: FakeLinearWrite[] = [];
  readonly issues: FakeLinearIssue[];
  readonly #key: string;
  readonly #readOnly: boolean;
  readonly #teams = [{ id: "team-eng", key: "ENG", name: "Engineering" }];
  /** The team's workflow states, as Linear names them. */
  readonly #states = [
    { id: "state-todo", name: "Todo", type: "unstarted" },
    { id: "state-progress", name: "In Progress", type: "started" },
    { id: "state-done", name: "Done", type: "completed" },
  ] as const;
  #next = 100;

  constructor(
    key: string,
    seed: {
      readonly issues?: readonly FakeLinearIssue[];
      readonly readOnly?: boolean;
    } = {}
  ) {
    this.#key = key;
    this.#readOnly = seed.readOnly ?? false;
    this.issues = (seed.issues ?? []).map((issue) =>
      Object.assign({}, issue, { comments: [...issue.comments] })
    );
  }

  #shown(issue: FakeLinearIssue) {
    return {
      id: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      url: `https://linear.app/northwind/issue/${issue.identifier}`,
      updatedAt: issue.updatedAt,
      state: { name: issue.state },
      assignee:
        issue.assignee === undefined
          ? null
          : { name: issue.assignee, displayName: issue.assignee },
    };
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/graphql" || request.method !== "POST") {
      return new Response("Not found", { status: 404 });
    }
    const body = requestSchema.parse(await request.json());
    const operation = body.operationName;
    this.hits.push(operation);
    if (request.headers.get("authorization") !== this.#key) {
      return graphError(
        400,
        "AUTHENTICATION_ERROR",
        "Authentication required, not authenticated"
      );
    }
    const { variables } = body;
    switch (operation) {
      case "Viewer":
        return Response.json({
          data: {
            viewer: {
              id: "user-1",
              name: "Ana Gomez",
              organization: { name: "Northwind" },
            },
          },
        });
      case "Teams":
        return Response.json({ data: { teams: { nodes: this.#teams } } });
      case "MyIssues": {
        const first = variables.first ?? 50;
        const filter = JSON.stringify(variables.filter ?? {});
        const words = /"containsIgnoreCase":"([^"]*)"/u
          .exec(filter)?.[1]
          ?.toLowerCase();
        // Theirs only where the filter asks for them; a cycle and a project by Linear's own fields.
        const theirs = filter.includes('"isMe"');
        const cycle = filter.includes('"isActive"')
          ? "current"
          : filter.includes('"isNext"')
            ? "next"
            : filter.includes('"isPrevious"')
              ? "previous"
              : undefined;
        const project = /"eqIgnoreCase":"([^"]*)"/u
          .exec(filter)?.[1]
          ?.toLowerCase();
        const nodes = this.issues
          .filter((issue) => !theirs || issue.mine)
          .filter((issue) => cycle === undefined || issue.cycle === cycle)
          .filter(
            (issue) =>
              project === undefined || issue.project?.toLowerCase() === project
          )
          .filter(
            (issue) =>
              issue.stateType !== "completed" && issue.stateType !== "canceled"
          )
          .filter(
            (issue) =>
              words === undefined || issue.title.toLowerCase().includes(words)
          )
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, first);
        return Response.json({
          data: { issues: { nodes: nodes.map((issue) => this.#shown(issue)) } },
        });
      }
      case "SearchIssues": {
        const term = (variables.term ?? "").toLowerCase();
        const first = variables.first ?? 50;
        const nodes = this.issues
          .filter(
            (issue) =>
              issue.title.toLowerCase().includes(term) ||
              issue.identifier.toLowerCase() === term ||
              (issue.description ?? "").toLowerCase().includes(term)
          )
          .slice(0, first);
        return Response.json({
          data: {
            searchIssues: { nodes: nodes.map((issue) => this.#shown(issue)) },
          },
        });
      }
      case "Issue": {
        const id = variables.id ?? "";
        const issue = this.issues.find(
          (candidate) => candidate.id === id || candidate.identifier === id
        );
        if (issue === undefined) {
          return Response.json(
            {
              data: null,
              errors: [
                {
                  message: "Entity not found: Issue",
                  extensions: { code: "INVALID_INPUT" },
                },
              ],
            },
            { status: 200 }
          );
        }
        return Response.json({
          data: {
            issue: {
              ...this.#shown(issue),
              description: issue.description ?? null,
              comments: {
                nodes: issue.comments.map((comment) => ({
                  body: comment.body,
                  createdAt: comment.createdAt,
                  user: { name: comment.user, displayName: comment.user },
                })),
              },
            },
          },
        });
      }
      case "IssueStates": {
        const id = variables.id ?? "";
        const issue = this.issues.find(
          (candidate) => candidate.id === id || candidate.identifier === id
        );
        return Response.json({
          data: {
            issue:
              issue === undefined
                ? null
                : {
                    id: issue.id,
                    team: {
                      states: {
                        nodes: this.#states.map(({ id: stateId, name }) => ({
                          id: stateId,
                          name,
                        })),
                      },
                    },
                  },
          },
        });
      }
      case "IssueUpdate": {
        if (this.#readOnly) {
          return Response.json({
            data: null,
            errors: [
              {
                message: "Forbidden: key has read access only",
                extensions: { code: "FORBIDDEN" },
              },
            ],
          });
        }
        const id = variables.id ?? "";
        const at = this.issues.findIndex(
          (candidate) => candidate.id === id || candidate.identifier === id
        );
        const issue = this.issues[at];
        const input = variables.input ?? {};
        const state = this.#states.find(
          (candidate) => candidate.id === input.stateId
        );
        if (
          issue === undefined ||
          (input.stateId !== undefined && state === undefined)
        ) {
          return Response.json({
            data: null,
            errors: [
              {
                message: "Entity not found",
                extensions: { code: "INVALID_INPUT" },
              },
            ],
          });
        }
        this.writes.push({ operation, input: { ...input, issueId: issue.id } });
        const changed: FakeLinearIssue = {
          ...issue,
          title: input.title ?? issue.title,
          description: input.description ?? issue.description,
          state: state?.name ?? issue.state,
          stateType: state?.type ?? issue.stateType,
          updatedAt: "2026-11-11T11:00:00.000Z",
        };
        this.issues[at] = changed;
        return Response.json({
          data: { issueUpdate: { success: true, issue: this.#shown(changed) } },
        });
      }
      case "CommentCreate":
      case "IssueCreate": {
        if (this.#readOnly) {
          return Response.json({
            data: null,
            errors: [
              {
                message: "Forbidden: key has read access only",
                extensions: { code: "FORBIDDEN" },
              },
            ],
          });
        }
        const input = variables.input ?? {};
        this.writes.push({ operation, input });
        if (operation === "CommentCreate") {
          const issue = this.issues.find(
            (candidate) => candidate.id === input.issueId
          );
          if (issue === undefined) {
            return Response.json({
              data: null,
              errors: [
                {
                  message: "Entity not found: Issue",
                  extensions: { code: "INVALID_INPUT" },
                },
              ],
            });
          }
          issue.comments.push({
            body: input.body ?? "",
            createdAt: "2026-11-11T10:00:00.000Z",
            user: "Ana Gomez",
          });
          this.#next += 1;
          return Response.json({
            data: {
              commentCreate: {
                success: true,
                comment: { id: `comment-${String(this.#next)}` },
              },
            },
          });
        }
        const team = this.#teams.find(
          (candidate) => candidate.id === input.teamId
        );
        if (team === undefined) {
          return Response.json({
            data: null,
            errors: [
              {
                message: "Entity not found: Team",
                extensions: { code: "INVALID_INPUT" },
              },
            ],
          });
        }
        this.#next += 1;
        const made: FakeLinearIssue = {
          id: `issue-${String(this.#next)}`,
          identifier: `${team.key}-${String(this.#next)}`,
          title: input.title ?? "",
          state: "Todo",
          stateType: "unstarted",
          mine: true,
          description: input.description ?? "",
          comments: [],
          updatedAt: "2026-11-11T10:00:00.000Z",
        };
        this.issues.push(made);
        return Response.json({
          data: { issueCreate: { success: true, issue: this.#shown(made) } },
        });
      }
      default:
        return graphError(
          400,
          "GRAPHQL_VALIDATION_FAILED",
          `Unknown operation ${operation}`
        );
    }
  }
}
