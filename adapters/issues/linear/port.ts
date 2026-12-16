/**
 * Linear's GraphQL API, read from its reference (wave 9, 9E, decision WA8), with a personal API
 * key sent as Linear asks, `Authorization: <key>` with no `Bearer`. Seven operations and nothing
 * else: the teams, open issues of theirs (assigned to them or made by them) or of a cycle or a project
 * (OWN81), a search by words, one
 * issue with its last comments, a comment, a new issue, and a change to one issue's title, words or
 * state (F07). Each write notifies a team, so each is asked about with its exact words before it
 * gets here, and none is retried, since Linear dedupes none.
 *
 * GraphQL answers 200 with `errors` as often as it answers an error status, so both are read: an
 * `AUTHENTICATION_ERROR` is a refused key, `RATELIMITED` waits, `FORBIDDEN` is a key that does not
 * reach this, and an entity Linear cannot find is nothing by that id.
 */
import { z } from "zod";
import { PortError, VendorStatusError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  AnswerTooLargeError,
  answerCapOf,
  readAllJson,
} from "@core/ports/read-body";
import { withVendorRetries } from "@core/ports/pacing";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  IssueTrackerPort,
  TrackedIssue,
  TrackedIssuesListed,
} from "@core/ports/work-apps";

const endpoint = "https://api.linear.app/graphql";
const callLimitMs = 10_000;

const issueFields =
  "id identifier title url updatedAt state { name } assignee { name displayName }";

const queries = {
  teams: "query Teams { teams(first: 50) { nodes { id key name } } }",
  mine: `query MyIssues($first: Int!, $filter: IssueFilter!) { issues(first: $first, filter: $filter, orderBy: updatedAt) { nodes { ${issueFields} } pageInfo { hasNextPage } } }`,
  search: `query SearchIssues($term: String!, $first: Int!) { searchIssues(term: $term, first: $first) { nodes { ${issueFields} } pageInfo { hasNextPage } } }`,
  issue: `query Issue($id: String!) { issue(id: $id) { ${issueFields} description comments(first: 30) { nodes { body createdAt user { name displayName } } } } }`,
  comment:
    "mutation CommentCreate($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id } } }",
  create: `mutation IssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${issueFields} } } }`,
  states:
    "query IssueStates($id: String!) { issue(id: $id) { id team { states(first: 100) { nodes { id name } } } } }",
  update: `mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${issueFields} } } }`,
} as const;

const personSchema = z
  .looseObject({
    name: z.string().nullish(),
    displayName: z.string().nullish(),
  })
  .nullish();

const issueSchema = z.looseObject({
  id: z.string().min(1),
  identifier: z.string().default(""),
  title: z.string().default(""),
  url: z.string().nullish(),
  updatedAt: z.string().nullish(),
  state: z.looseObject({ name: z.string().nullish() }).nullish(),
  assignee: personSchema,
});

const nodesOf = <T extends z.ZodType>(item: T) =>
  z.looseObject({ nodes: z.array(item).default([]) });

/**
 * A page of issues with Linear's own word on a next page (nx-figures, OWN219): `hasNextPage` as
 * its page info writes it, and nothing where it writes none.
 */
const pageOf = <T extends z.ZodType>(item: T) =>
  nodesOf(item).extend({
    pageInfo: z.looseObject({ hasNextPage: z.boolean().optional() }).optional(),
  });

const errorsSchema = z
  .array(
    z.looseObject({
      message: z.string().default(""),
      extensions: z
        .looseObject({
          code: z.string().optional(),
          type: z.string().optional(),
        })
        .optional(),
    })
  )
  .optional();

/**
 * Linear's answer past what one read takes (RLY9, RLY53): the call fails, and nothing of it
 * is kept.
 */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Linear's answer was more than one read takes.",
} as const;

/** An answer that broke off as it was read (RLY62): nothing of it is read. */
const brokeOff = {
  code: "connector.unreadable",
  message: "Linear's answer broke off.",
} as const;

/** A change's answer that broke off: it may have landed, and it is never sent again. */
const changeBrokeOff = {
  code: "connector.outcome_unknown",
  message: "Linear's answer to a change broke off: it may have landed.",
} as const;

function nameOf(person: z.infer<typeof personSchema>) {
  return person?.displayName ?? person?.name ?? undefined;
}

function issueOf(issue: z.infer<typeof issueSchema>): TrackedIssue {
  return {
    id: issue.id,
    key: issue.identifier,
    title: issue.title,
    state: issue.state?.name ?? undefined,
    assignee: nameOf(issue.assignee),
    url: issue.url ?? undefined,
    updatedAt: issue.updatedAt ?? undefined,
  };
}

/** Issues as a search hands them over, with Linear's own word on whether more matched (OWN219). */
function listedOf(page: {
  readonly nodes: readonly z.infer<typeof issueSchema>[];
  readonly pageInfo?:
    | { readonly hasNextPage?: boolean | undefined }
    | undefined;
}): TrackedIssuesListed {
  return Object.assign(page.nodes.map(issueOf), {
    more: page.pageInfo?.hasNextPage,
  });
}

function failureOf(
  status: number,
  errors: z.infer<typeof errorsSchema>
): PortError {
  const codes = (errors ?? []).map(
    (error) =>
      `${error.extensions?.code ?? ""} ${error.extensions?.type ?? ""} ${error.message}`
  );
  const said = (pattern: RegExp) => codes.some((code) => pattern.test(code));
  if (status === 401 || said(/AUTHENTICATION_ERROR|authentication/iu)) {
    return new PortError("connector.unauthorized", "Linear refused the key.");
  }
  // A limit Linear answers before doing anything (GRL2, GRL3).
  if (status === 429 || said(/RATELIMITED|rate.?limit/iu)) {
    return new VendorStatusError(
      "connector.rate_limited",
      "Linear asked us to slow down.",
      { status: 429, reason: "rate", retryAfterMs: undefined, retryable: true }
    );
  }
  if (status >= 500) {
    return new VendorStatusError(
      "connector.status",
      `Linear answered ${String(status)}.`,
      { status, reason: "backend", retryAfterMs: undefined, retryable: true }
    );
  }
  if (status === 403 || said(/FORBIDDEN|forbidden|permission/iu)) {
    return new PortError(
      "connector.forbidden",
      "That key does not allow this."
    );
  }
  if (said(/not found|ENTITY_NOT_FOUND|could not find/iu)) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  return new PortError(
    "connector.status",
    `Linear answered ${String(status)}.`,
    { retryable: status >= 500 }
  );
}

/** What a query's variables hold: plain JSON, never a function or a class. */
type Variable =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly Variable[]
  | { readonly [key: string]: Variable };

/** What `issueUpdate` is sent: only the fields that were named (F07, CWK4). */
type IssueChange = Partial<Record<"title" | "description" | "stateId", string>>;

export function createLinearPort(deps: AdapterDeps): IssueTrackerPort {
  /**
   * One GraphQL request, tried again (GRL2): a query on a limit, Linear's own fault or no answer; a
   * mutation only on a limit, which Linear answers before it changes anything.
   */
  async function ask<T>(
    access: ConnectorAccess,
    query: string,
    variables: Readonly<Record<string, Variable>>,
    ctl: Ctl,
    data: z.ZodType<T>
  ): Promise<T> {
    return withVendorRetries(
      () => askOnce(access, query, variables, ctl, data),
      {
        ctl,
        now: deps.now,
        safety: query.startsWith("mutation") ? "refused_only" : "safe",
        policy: deps.vendorCalls,
      }
    );
  }

  async function askOnce<T>(
    access: ConnectorAccess,
    query: string,
    variables: Readonly<Record<string, Variable>>,
    ctl: Ctl,
    data: z.ZodType<T>
  ): Promise<T> {
    const operationName = /^(?:query|mutation) (\w+)/u.exec(query)?.[1];
    const response = await deps
      .fetch(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: access.accessToken,
        },
        body: JSON.stringify({ query, variables, operationName }),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("connector.unreachable", "Linear did not answer.", {
          cause,
          retryable: true,
        });
      });
    // Read whole or not at all, never past the cap (RLY9, RLY53).
    // A body that breaks off is no read (RLY62); a change's may have landed, never sent again.
    const body = await readAllJson(
      response,
      answerCapOf(deps.vendorCalls),
      tooLargeAnswer,
      ctl.noteAnswerBytes,
      query.startsWith("mutation") ? changeBrokeOff : brokeOff
    ).catch((cause: unknown) => {
      // A failure's body that broke off: its status still says what failed.
      if (response.ok || cause instanceof AnswerTooLargeError) throw cause;
      return undefined;
    });
    const parsed = z
      .looseObject({ data: data.nullish(), errors: errorsSchema })
      .safeParse(body);
    const errors = parsed.success ? parsed.data.errors : undefined;
    if (!response.ok || (errors !== undefined && errors.length > 0)) {
      throw failureOf(response.status, errors);
    }
    if (
      !parsed.success ||
      parsed.data.data === undefined ||
      parsed.data.data === null
    ) {
      throw new PortError(
        "connector.unreadable",
        "Linear's answer did not parse."
      );
    }
    return parsed.data.data;
  }

  return {
    async teams(request, ctl) {
      const data = await ask(
        request.access,
        queries.teams,
        {},
        ctl,
        z.looseObject({
          teams: nodesOf(
            z.looseObject({
              id: z.string(),
              key: z.string().default(""),
              name: z.string().default(""),
            })
          ),
        })
      );
      return data.teams.nodes.map(({ id, key, name }) => ({ id, key, name }));
    },
    async search(request, ctl) {
      const first = Math.min(Math.max(request.maxResults, 1), 50);
      const words = request.text.trim().slice(0, 200);
      const project = request.project?.trim().slice(0, 200);
      // A cycle's or a project's open issues, whoever they are assigned to (OWN81).
      if (
        request.cycle !== undefined ||
        (project !== undefined && project !== "")
      ) {
        const open = { state: { type: { nin: ["completed", "canceled"] } } };
        const cycle =
          request.cycle === undefined
            ? []
            : [
                {
                  cycle: {
                    [request.cycle === "current"
                      ? "isActive"
                      : request.cycle === "next"
                        ? "isNext"
                        : "isPrevious"]: { eq: true },
                  },
                },
              ];
        const named =
          project === undefined || project === ""
            ? []
            : [{ project: { name: { eqIgnoreCase: project } } }];
        const theirs = request.mine
          ? [
              {
                or: [
                  { assignee: { isMe: { eq: true } } },
                  { creator: { isMe: { eq: true } } },
                ],
              },
            ]
          : [];
        const titled =
          words === "" ? [] : [{ title: { containsIgnoreCase: words } }];
        const data = await ask(
          request.access,
          queries.mine,
          {
            first,
            filter: { and: [open, ...cycle, ...named, ...theirs, ...titled] },
          },
          ctl,
          z.looseObject({ issues: pageOf(issueSchema) })
        );
        return listedOf(data.issues);
      }
      if (request.mine) {
        // Theirs and still open: assigned to them or made by them, and words in the title.
        const theirs = {
          or: [
            { assignee: { isMe: { eq: true } } },
            { creator: { isMe: { eq: true } } },
          ],
        };
        const open = { state: { type: { nin: ["completed", "canceled"] } } };
        const filter =
          words === ""
            ? { and: [theirs, open] }
            : { and: [theirs, open, { title: { containsIgnoreCase: words } }] };
        const data = await ask(
          request.access,
          queries.mine,
          { first, filter },
          ctl,
          z.looseObject({ issues: pageOf(issueSchema) })
        );
        return listedOf(data.issues);
      }
      if (words === "") return [];
      const data = await ask(
        request.access,
        queries.search,
        { term: words, first },
        ctl,
        z.looseObject({ searchIssues: pageOf(issueSchema) })
      );
      return listedOf(data.searchIssues);
    },
    async read(request, ctl) {
      const data = await ask(
        request.access,
        queries.issue,
        { id: request.issueId },
        ctl,
        z.looseObject({
          issue: issueSchema
            .extend({
              description: z.string().nullish(),
              comments: nodesOf(
                z.looseObject({
                  body: z.string().default(""),
                  createdAt: z.string().default(""),
                  user: personSchema,
                })
              ).default({ nodes: [] }),
            })
            .nullish(),
        })
      );
      if (!data.issue) {
        throw new PortError("connector.not_found", "Nothing by that id.");
      }
      return {
        issue: issueOf(data.issue),
        description: data.issue.description ?? "",
        comments: data.issue.comments.nodes.map((comment) => ({
          author: nameOf(comment.user),
          text: comment.body,
          at: comment.createdAt,
        })),
      };
    },
    async comment(request, ctl) {
      const data = await ask(
        request.access,
        queries.comment,
        { input: { issueId: request.issueId, body: request.text } },
        ctl,
        z.looseObject({
          commentCreate: z.looseObject({
            success: z.boolean(),
            comment: z.looseObject({ id: z.string() }).nullish(),
          }),
        })
      );
      if (!data.commentCreate.success || !data.commentCreate.comment) {
        throw new PortError(
          "connector.outcome_unknown",
          "Linear did not say the comment was made."
        );
      }
      return { id: data.commentCreate.comment.id };
    },
    async create(request, ctl) {
      const data = await ask(
        request.access,
        queries.create,
        {
          input: {
            teamId: request.teamId,
            title: request.title,
            description: request.description,
          },
        },
        ctl,
        z.looseObject({
          issueCreate: z.looseObject({
            success: z.boolean(),
            issue: issueSchema.nullish(),
          }),
        })
      );
      if (!data.issueCreate.success || !data.issueCreate.issue) {
        throw new PortError(
          "connector.outcome_unknown",
          "Linear did not say the issue was made."
        );
      }
      return issueOf(data.issueCreate.issue);
    },
    // `issueUpdate` with only what was named: a state by its name on the issue's own team, read
    // first, so a name Linear's team does not have changes nothing (F07, CWK4).
    async update(request, ctl) {
      let stateId: string | undefined;
      if (request.state !== undefined) {
        const data = await ask(
          request.access,
          queries.states,
          { id: request.issueId },
          ctl,
          z.looseObject({
            issue: z
              .looseObject({
                team: z
                  .looseObject({
                    states: nodesOf(
                      z.looseObject({
                        id: z.string(),
                        name: z.string().default(""),
                      })
                    ),
                  })
                  .nullish(),
              })
              .nullish(),
          })
        );
        if (!data.issue) {
          throw new PortError("connector.not_found", "Nothing by that id.");
        }
        const said = request.state.trim().toLowerCase();
        stateId = data.issue.team?.states.nodes.find(
          (state) => state.name.trim().toLowerCase() === said
        )?.id;
        if (stateId === undefined) {
          throw new PortError(
            "connector.not_found",
            "That issue's team has no state by that name."
          );
        }
      }
      // Only what was named goes on the wire: a field left out is never sent as empty.
      const input: IssueChange = {};
      if (request.title !== undefined) input.title = request.title;
      if (request.description !== undefined) {
        input.description = request.description;
      }
      if (stateId !== undefined) input.stateId = stateId;
      if (Object.keys(input).length === 0) {
        throw new PortError("connector.unsupported", "Nothing to change.");
      }
      const data = await ask(
        request.access,
        queries.update,
        { id: request.issueId, input },
        ctl,
        z.looseObject({
          issueUpdate: z.looseObject({
            success: z.boolean(),
            issue: issueSchema.nullish(),
          }),
        })
      );
      if (!data.issueUpdate.success || !data.issueUpdate.issue) {
        throw new PortError(
          "connector.outcome_unknown",
          "Linear did not say the issue was changed."
        );
      }
      return issueOf(data.issueUpdate.issue);
    },
  };
}
