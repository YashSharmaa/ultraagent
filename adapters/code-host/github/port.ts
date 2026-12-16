/**
 * GitHub's REST API, version `2022-11-28` (supported until March 2028), read from its reference
 * (wave 9, 9E, decision WA9), with the person's own fine-grained token as a bearer token. Six
 * things and nothing else:
 *
 * - **A repository's open pull requests or issues** (OWN81), whoever they involve, newest first,
 *   with their labels, milestone, author and age, filtered by a label or a milestone by name in our
 *   code, and each pull request's checks on its newest commit where the token reaches them.
 * - **Whether they belong to a repository** (OWN96), by `GET /repos/{owner}/{repo}`: more than
 *   read on it (admin, maintain, push or triage), or a private one their token reaches.
 * - **What wants them**: open pull requests asking for their review, and open issues and pull
 *   requests assigned to them or mentioning them, by the issue search with `@me` (the notifications
 *   API takes no fine-grained token), merged and newest first.
 * - **One issue or pull request** with its last 30 comments. Code is never fetched or run.
 * - **A comment**, in exactly the words they said yes to, never retried, since GitHub dedupes none.
 * - **A new issue** with a title and words they said yes to, and nothing else on it (F07, CWK4).
 *
 * GitHub refuses a call with no `User-Agent`, so one goes that names no person and no product.
 */
import { z } from "zod";
import { PortError, VendorStatusError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  boundedAll,
  retryAfterMsOf,
  vendorCallDefaults,
  withVendorRetries,
} from "@core/ports/pacing";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  CodeHostItem,
  CodeHostListed,
  CodeHostPort,
} from "@core/ports/work-apps";

const apiRoot = "https://api.github.com";
const callLimitMs = 10_000;
const repositoryPattern =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/u;

/** What wants them, one search each. */
const inboxSearches = [
  "is:open is:pr review-requested:@me",
  "is:open assignee:@me",
  "is:open mentions:@me",
] as const;

const itemSchema = z.looseObject({
  id: z.number(),
  number: z.number().int(),
  title: z.string().default(""),
  state: z.string().optional(),
  html_url: z.string().optional(),
  updated_at: z.string().optional(),
  repository_url: z.string().optional(),
  pull_request: z.looseObject({}).optional(),
  body: z.string().nullish(),
  /** How many comments it has, so the read asks for the last page (finding 15). */
  comments: z.number().int().nonnegative().optional(),
});

const searchSchema = z.looseObject({ items: z.array(itemSchema).default([]) });

/** A repository as `GET /repos/{owner}/{repo}` gives it: private or not, and what they may do. */
const repositorySchema = z.looseObject({
  private: z.boolean().default(false),
  permissions: z
    .looseObject({
      admin: z.boolean().default(false),
      maintain: z.boolean().default(false),
      push: z.boolean().default(false),
      triage: z.boolean().default(false),
    })
    .optional(),
});

/** One open item of a repository's list: an issue's or a pull request's own fields. */
const listedSchema = itemSchema.extend({
  created_at: z.string().optional(),
  user: z.looseObject({ login: z.string() }).nullish(),
  labels: z.array(z.looseObject({ name: z.string().default("") })).default([]),
  milestone: z.looseObject({ title: z.string().default("") }).nullish(),
  head: z.looseObject({ sha: z.string() }).optional(),
});

/** One list read of a repository: GitHub's largest page. */
const listPage = 100;
/** The most items a list hands back, and the most pull requests whose checks are read. */
const listMost = 30;

const checkRunsSchema = z.looseObject({
  check_runs: z
    .array(
      z.looseObject({
        status: z.string().optional(),
        conclusion: z.string().nullish(),
      })
    )
    .default([]),
});

/** How a commit's check runs ended, by GitHub's own states. */
function checksOf(
  runs: z.infer<typeof checkRunsSchema>["check_runs"]
): CodeHostListed["checks"] {
  if (runs.length === 0) return "none";
  if (
    runs.some((run) =>
      [
        "failure",
        "timed_out",
        "cancelled",
        "action_required",
        "startup_failure",
      ].includes(run.conclusion ?? "")
    )
  ) {
    return "failing";
  }
  if (runs.some((run) => run.status !== "completed")) return "pending";
  return "passing";
}

/** An item's label names, as GitHub lists them. */
const labelsOf = (item: z.infer<typeof listedSchema>) =>
  item.labels.map((label) => label.name);

const sameName = (a: string, b: string) =>
  a.normalize("NFKC").toLowerCase() === b.normalize("NFKC").toLowerCase();

const commentSchema = z.looseObject({
  id: z.number(),
  body: z.string().nullish(),
  created_at: z.string().default(""),
  user: z.looseObject({ login: z.string() }).nullish(),
});

function repositoryOf(item: z.infer<typeof itemSchema>, fallback?: string) {
  const fromUrl = /\/repos\/([^/]+\/[^/]+)$/u.exec(
    item.repository_url ?? ""
  )?.[1];
  return fromUrl ?? fallback ?? "";
}

function itemOf(
  item: z.infer<typeof itemSchema>,
  fallback?: string
): CodeHostItem {
  return {
    id: String(item.id),
    kind: item.pull_request === undefined ? "issue" : "pull_request",
    repository: repositoryOf(item, fallback),
    title: item.title,
    state: item.state,
    url: item.html_url,
    updatedAt: item.updated_at,
  };
}

/**
 * When GitHub says to go again: its `Retry-After` (a secondary limit), or the reset of the primary
 * one (`x-ratelimit-reset`, in epoch seconds), which can be an hour off and then ends the tries.
 */
function githubWaitMs(response: Response, now: number) {
  const named = retryAfterMsOf(response.headers.get("retry-after"), now);
  if (named !== undefined) return named;
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  return Number.isFinite(reset) && reset > 0
    ? Math.max(0, reset * 1000 - now)
    : undefined;
}

function errorOf(response: Response, now: number) {
  const { status } = response;
  if (status === 401) {
    return new PortError("connector.unauthorized", "GitHub refused the token.");
  }
  // A limit GitHub answers before doing anything, with the wait it named (GRL2, GRL3).
  if (
    status === 429 ||
    (status === 403 && response.headers.get("x-ratelimit-remaining") === "0")
  ) {
    return new VendorStatusError(
      "connector.rate_limited",
      "GitHub asked us to slow down.",
      {
        status,
        reason: "rate",
        retryAfterMs: githubWaitMs(response, now),
        retryable: true,
      }
    );
  }
  if (status >= 500) {
    return new VendorStatusError(
      "connector.status",
      `GitHub answered ${String(status)}.`,
      { status, reason: "backend", retryAfterMs: undefined, retryable: true }
    );
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "That token does not allow this."
    );
  }
  // GitHub answers 404 for a private repository the token cannot see, as for one that is not there.
  if (status === 404 || status === 410) {
    return new PortError(
      "connector.not_found",
      "Nothing there that this token reaches."
    );
  }
  return new PortError(
    "connector.status",
    `GitHub answered ${String(status)}.`,
    { retryable: status >= 500 }
  );
}

export function createGithubPort(deps: AdapterDeps): CodeHostPort {
  /**
   * One request, tried again (GRL2): a read on a limit, GitHub's own fault or no answer; a comment
   * or an issue made only on a limit, which GitHub answers before it makes anything.
   */
  async function call<T>(
    access: ConnectorAccess,
    path: string,
    ctl: Ctl,
    schema: z.ZodType<T>,
    init: {
      readonly method?: string;
      readonly body?: unknown;
      /** Hands on the answer's Link header, GitHub's own word on a next page (OWN218). */
      readonly onLink?: (link: string | null) => void;
    } = {}
  ): Promise<T> {
    return withVendorRetries(() => callOnce(access, path, ctl, schema, init), {
      ctl,
      now: deps.now,
      safety: (init.method ?? "GET") === "GET" ? "safe" : "refused_only",
      policy: deps.vendorCalls,
    });
  }

  async function callOnce<T>(
    access: ConnectorAccess,
    path: string,
    ctl: Ctl,
    schema: z.ZodType<T>,
    init: {
      readonly method?: string;
      readonly body?: unknown;
      readonly onLink?: (link: string | null) => void;
    }
  ): Promise<T> {
    const headers = new Headers({
      accept: "application/vnd.github+json",
      authorization: `Bearer ${access.accessToken}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "work-apps-connector",
    });
    if (init.body !== undefined)
      headers.set("content-type", "application/json");
    const response = await deps
      .fetch(`${apiRoot}${path}`, {
        method: init.method ?? "GET",
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("connector.unreachable", "GitHub did not answer.", {
          cause,
          retryable: true,
        });
      });
    if (!response.ok) {
      const failure = errorOf(response, deps.now());
      await response.body?.cancel();
      throw failure;
    }
    const parsed = schema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!parsed.success) {
      throw new PortError(
        "connector.unreadable",
        "GitHub's answer did not parse."
      );
    }
    init.onLink?.(response.headers.get("link"));
    return parsed.data;
  }

  const target = (repository: string, number: number) => {
    if (
      !repositoryPattern.test(repository) ||
      !Number.isInteger(number) ||
      number < 1
    ) {
      throw new PortError(
        "connector.not_found",
        "Nothing there that this token reaches."
      );
    }
    return `/repos/${repository}/issues/${String(number)}`;
  };

  return {
    async standing(request, ctl) {
      if (!repositoryPattern.test(request.repository)) {
        throw new PortError(
          "connector.not_found",
          "Nothing there that this token reaches."
        );
      }
      const found = await call(
        request.access,
        `/repos/${request.repository}`,
        ctl,
        repositorySchema
      );
      const may = found.permissions;
      return found.private ||
        may?.admin === true ||
        may?.maintain === true ||
        may?.push === true ||
        may?.triage === true
        ? "member"
        : "outsider";
    },
    async list(request, ctl) {
      if (!repositoryPattern.test(request.repository)) {
        throw new PortError(
          "connector.not_found",
          "Nothing there that this token reaches."
        );
      }
      const most = Math.min(Math.max(request.maxResults, 1), listMost);
      const query = new URLSearchParams({
        state: "open",
        sort: "created",
        direction: "desc",
        per_page: String(listPage),
      }).toString();
      const pulls = request.kind === "pull_request";
      // GitHub's own word on a next page (OWN218): its Link header names one where more follow.
      let nextPage: boolean | undefined;
      const listed = await call(
        request.access,
        `/repos/${request.repository}/${pulls ? "pulls" : "issues"}?${query}`,
        ctl,
        z.array(listedSchema),
        {
          onLink: (link) => {
            nextPage = link !== null && /rel="next"/u.test(link);
          },
        }
      );
      // The issues list holds pull requests too: an issue is one with none of a pull request's.
      const kept = listed
        .filter((item) => pulls || item.pull_request === undefined)
        .filter(
          (item) =>
            request.label === undefined ||
            labelsOf(item).some((name) => sameName(name, request.label ?? ""))
        )
        .filter(
          (item) =>
            request.milestone === undefined ||
            sameName(item.milestone?.title ?? "", request.milestone)
        );
      const shown = kept.slice(0, most);
      // A pull request's checks on its newest commit; a token that cannot read checks reads none.
      const checks = pulls
        ? await boundedAll(
            shown,
            (deps.vendorCalls ?? vendorCallDefaults).inFlight,
            async (item) => {
              const sha = item.head?.sha;
              if (sha === undefined || !/^[0-9a-f]{7,64}$/iu.test(sha)) {
                return undefined;
              }
              try {
                const runs = await call(
                  request.access,
                  `/repos/${request.repository}/commits/${sha}/check-runs?per_page=100`,
                  ctl,
                  checkRunsSchema
                );
                return checksOf(runs.check_runs);
              } catch (cause) {
                if (
                  cause instanceof PortError &&
                  (cause.code === "connector.forbidden" ||
                    cause.code === "connector.not_found")
                ) {
                  return undefined;
                }
                throw cause;
              }
            }
          )
        : shown.map(() => undefined);
      return {
        items: shown.map((item, at) => ({
          ...itemOf(item, request.repository),
          kind: pulls ? "pull_request" : "issue",
          number: item.number,
          labels: labelsOf(item),
          milestone: item.milestone?.title,
          author: item.user?.login,
          createdAt: item.created_at,
          checks: checks[at],
        })),
        // Both from the one word GitHub gave on a next page (CNX8): a full page is read as more only
        // where it gave none, so a list is never said whole and cut at once.
        more:
          (nextPage ?? listed.length >= listPage) || kept.length > shown.length,
        // Every open one, on GitHub's own word: no next page, and every one kept shown (OWN218).
        whole: nextPage === false && kept.length === shown.length,
      };
    },
    async inbox(request, ctl) {
      const each = Math.min(Math.max(request.maxResults, 1), 50);
      const found = await Promise.all(
        inboxSearches.map((query) =>
          call(
            request.access,
            `/search/issues?${new URLSearchParams({
              q: query,
              sort: "updated",
              order: "desc",
              per_page: String(each),
            }).toString()}`,
            ctl,
            searchSchema
          )
        )
      );
      const seen = new Set<number>();
      return found
        .flatMap((answer) => answer.items)
        .filter((item) => {
          if (seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        })
        .map((item) => itemOf(item))
        .toSorted((a, b) =>
          (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")
        )
        .slice(0, each);
    },
    async read(request, ctl) {
      const path = target(request.repository, request.number);
      // Comments come oldest first, 100 to a page: the last 30 are on the last page, and on the
      // one before it when the last holds fewer than 30 (finding 15).
      const item = await call(request.access, path, ctl, itemSchema);
      const last = Math.max(1, Math.ceil((item.comments ?? 0) / 100));
      const pageOf = (page: number) =>
        call(
          request.access,
          `${path}/comments?per_page=100&page=${String(page)}`,
          ctl,
          z.array(commentSchema)
        );
      const lastPage = await pageOf(last);
      const comments =
        lastPage.length < 30 && last > 1
          ? [...(await pageOf(last - 1)), ...lastPage]
          : lastPage;
      return {
        item: itemOf(item, request.repository),
        body: item.body ?? "",
        comments: comments.slice(-30).map((comment) => ({
          author: comment.user?.login,
          text: comment.body ?? "",
          at: comment.created_at,
        })),
      };
    },
    async comment(request, ctl) {
      const made = await call(
        request.access,
        `${target(request.repository, request.number)}/comments`,
        ctl,
        z.looseObject({ id: z.number() }),
        { method: "POST", body: { body: request.text } }
      );
      return { id: String(made.id) };
    },
    // `POST /repos/{owner}/{repo}/issues` with a title and a body and nothing else: no labels,
    // assignees or milestone, which notify more people than were asked about.
    async createIssue(request, ctl) {
      if (!repositoryPattern.test(request.repository)) {
        throw new PortError(
          "connector.not_found",
          "Nothing there that this token reaches."
        );
      }
      const made = await call(
        request.access,
        `/repos/${request.repository}/issues`,
        ctl,
        itemSchema,
        {
          method: "POST",
          body: { title: request.title, body: request.body },
        }
      );
      return { item: itemOf(made, request.repository), number: made.number };
    },
  };
}
