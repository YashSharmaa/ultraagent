/**
 * GitHub's REST API (version 2022-11-28) in its own wire format, in memory, so the real adapters
 * parse real bytes (wave 9, 9E): `GET /user`, `GET /search/issues` with `review-requested:@me`,
 * `assignee:@me` and `mentions:@me`, an issue or pull request by number with its comments, `POST`
 * a comment, `POST` a new issue in a repository the token sees (F07), and a repository's open
 * pull requests or issues with each pull request's check runs on its newest commit (OWN81), and a
 * repository itself with what the person may do there (OWN96). A token is a bearer
 * token; a missing `User-Agent` is refused as GitHub refuses it, and a token planted as read-only
 * gets 403 on a comment or an issue. A private repository the token
 * cannot see answers 404, as GitHub does. Nothing here reaches GitHub.
 */
import { z } from "zod";

const commentBodySchema = z.looseObject({ body: z.string().default("") });
const issueBodySchema = z.looseObject({
  title: z.string().min(1),
  body: z.string().nullish(),
});

export interface FakeGithubItem {
  readonly id: number;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly pullRequest: boolean;
  readonly state?: "open" | "closed";
  readonly body?: string;
  readonly reviewRequested?: boolean;
  readonly assigned?: boolean;
  readonly mentioned?: boolean;
  readonly updatedAt: string;
  readonly comments?: readonly {
    readonly login: string;
    readonly body: string;
    readonly at: string;
  }[];
  /** Behind a repository the token cannot see. */
  readonly hidden?: boolean;
  /** Its labels, milestone, author and when it was opened (OWN81). */
  readonly labels?: readonly string[];
  readonly milestone?: string;
  readonly author?: string;
  readonly createdAt?: string;
  /** A pull request's check runs on its newest commit; "forbidden" as a token without Checks read. */
  readonly checks?:
    | readonly { readonly status: string; readonly conclusion: string | null }[]
    | "forbidden";
}

export interface FakeGithubWrite {
  readonly path: string;
  readonly body: string;
}

export class FakeGithub {
  readonly hits: string[] = [];
  readonly writes: FakeGithubWrite[] = [];
  readonly items: FakeGithubItem[];
  readonly #token: string;
  readonly #readOnly: boolean;
  /** Public repositories the token reads but the person does not belong to (OWN96). */
  readonly #outside: ReadonlySet<string>;
  readonly #comments = new Map<
    string,
    { id: number; login: string; body: string; at: string }[]
  >();
  #next = 9000;

  constructor(
    token: string,
    seed: {
      readonly items?: readonly FakeGithubItem[];
      readonly readOnly?: boolean;
      readonly outside?: readonly string[];
    } = {}
  ) {
    this.#token = token;
    this.#readOnly = seed.readOnly ?? false;
    this.#outside = new Set(seed.outside ?? []);
    this.items = [...(seed.items ?? [])];
    for (const item of this.items) {
      this.#comments.set(
        `${item.repository}#${String(item.number)}`,
        (item.comments ?? []).map((comment) => {
          this.#next += 1;
          return {
            id: this.#next,
            login: comment.login,
            body: comment.body,
            at: comment.at,
          };
        })
      );
    }
  }

  #issue(item: FakeGithubItem) {
    const issue = {
      id: item.id,
      number: item.number,
      title: item.title,
      state: item.state ?? "open",
      html_url: `https://github.com/${item.repository}/${item.pullRequest ? "pull" : "issues"}/${String(item.number)}`,
      updated_at: item.updatedAt,
      repository_url: `https://api.github.com/repos/${item.repository}`,
      body: item.body ?? null,
      user: { login: item.author ?? "someone" },
      created_at: item.createdAt ?? item.updatedAt,
      labels: (item.labels ?? []).map((name, at) => ({ id: at + 1, name })),
      milestone:
        item.milestone === undefined ? null : { title: item.milestone },
    };
    // GitHub marks a pull request by this field alone, and leaves it out of an issue.
    return item.pullRequest
      ? {
          ...issue,
          pull_request: {
            url: `https://api.github.com/repos/${item.repository}/pulls/${String(item.number)}`,
          },
        }
      : issue;
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    this.hits.push(
      `${method} ${url.pathname}${url.pathname === "/search/issues" ? `?q=${url.searchParams.get("q") ?? ""}` : ""}`
    );
    if (!request.headers.get("user-agent")) {
      return Response.json(
        {
          message:
            "Request forbidden by administrative rules. Please make sure your request has a User-Agent header",
        },
        { status: 403 }
      );
    }
    if (request.headers.get("authorization") !== `Bearer ${this.#token}`) {
      return Response.json(
        {
          message: "Bad credentials",
          documentation_url: "https://docs.github.com/rest",
          status: "401",
        },
        { status: 401 }
      );
    }
    if (url.pathname === "/user" && method === "GET") {
      return Response.json({
        login: "anagomez",
        id: 1,
        name: "Ana Gomez",
        type: "User",
      });
    }
    if (url.pathname === "/search/issues" && method === "GET") {
      const query = url.searchParams.get("q") ?? "";
      const perPage = Number(url.searchParams.get("per_page") ?? "30");
      const matches = this.items
        .filter((item) => !item.hidden && (item.state ?? "open") === "open")
        .filter((item) =>
          query.includes("review-requested:@me")
            ? item.pullRequest && item.reviewRequested === true
            : query.includes("assignee:@me")
              ? item.assigned === true
              : query.includes("mentions:@me")
                ? item.mentioned === true
                : false
        )
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, perPage);
      return Response.json({
        total_count: matches.length,
        incomplete_results: false,
        items: matches.map((item) => this.#issue(item)),
      });
    }
    // A repository itself (OWN96): what the token's person may do there. One named in `outside`
    // is public and theirs to read alone; any other the items hold is one they push to.
    const repo = /^\/repos\/([^/]+\/[^/]+)$/u.exec(url.pathname);
    if (repo && method === "GET") {
      const repository = repo[1] ?? "";
      const seen = this.items.filter((item) => item.repository === repository);
      const outside = this.#outside.has(repository);
      if (
        (!outside && seen.length === 0) ||
        seen.some((item) => item.hidden === true)
      ) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      return Response.json({
        full_name: repository,
        private: false,
        permissions: {
          admin: false,
          maintain: false,
          push: !outside,
          triage: !outside,
          pull: true,
        },
      });
    }
    // A repository's open pull requests or issues, newest opened first (OWN81). The issues list
    // holds its pull requests too, as GitHub's does.
    const listing = /^\/repos\/([^/]+\/[^/]+)\/(pulls|issues)$/u.exec(
      url.pathname
    );
    if (listing && method === "GET") {
      const [, repository, kind] = listing;
      const seen = this.items.filter((item) => item.repository === repository);
      if (seen.length === 0 || seen.some((item) => item.hidden === true)) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      const perPage = Number(url.searchParams.get("per_page") ?? "30");
      const open = seen
        .filter((item) => (item.state ?? "open") === "open")
        .filter((item) => kind === "issues" || item.pullRequest)
        .toSorted((a, b) =>
          (b.createdAt ?? b.updatedAt).localeCompare(a.createdAt ?? a.updatedAt)
        )
        .slice(0, perPage);
      return Response.json(
        open.map((item) =>
          // A pull request's newest commit, by its number, for its check runs.
          kind === "pulls"
            ? Object.assign(this.#issue(item), {
                head: { sha: `a1b2c3d${String(item.number).padStart(4, "0")}` },
              })
            : this.#issue(item)
        )
      );
    }
    const runs =
      /^\/repos\/([^/]+\/[^/]+)\/commits\/a1b2c3d(\d{4})\/check-runs$/u.exec(
        url.pathname
      );
    if (runs && method === "GET") {
      const item = this.items.find(
        (candidate) =>
          candidate.repository === runs[1] &&
          candidate.number === Number(runs[2])
      );
      if (item?.checks === "forbidden") {
        return Response.json(
          { message: "Resource not accessible by personal access token" },
          { status: 403 }
        );
      }
      const checkRuns = item?.checks ?? [];
      return Response.json({
        total_count: checkRuns.length,
        check_runs: checkRuns.map((run, at) =>
          Object.assign({ id: at + 1 }, run)
        ),
      });
    }
    // `POST /repos/{owner}/{repo}/issues`: a new issue, in a repository the token sees.
    const newIssue = /^\/repos\/([^/]+\/[^/]+)\/issues$/u.exec(url.pathname);
    if (newIssue && method === "POST") {
      const repository = newIssue[1] ?? "";
      const seen = this.items.filter((item) => item.repository === repository);
      if (seen.length === 0 || seen.some((item) => item.hidden === true)) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      if (this.#readOnly) {
        return Response.json(
          { message: "Resource not accessible by personal access token" },
          { status: 403 }
        );
      }
      const body = await request.text();
      const said = issueBodySchema.safeParse(JSON.parse(body));
      if (!said.success) {
        return Response.json(
          { message: "Validation Failed", errors: [{ field: "title" }] },
          { status: 422 }
        );
      }
      this.writes.push({ path: url.pathname, body });
      this.#next += 1;
      const made: FakeGithubItem = {
        id: this.#next,
        repository,
        number: Math.max(...seen.map((item) => item.number)) + 1,
        title: said.data.title,
        pullRequest: false,
        body: said.data.body ?? "",
        updatedAt: "2026-11-11T10:00:00Z",
      };
      this.items.push(made);
      this.#comments.set(`${repository}#${String(made.number)}`, []);
      return Response.json(this.#issue(made), { status: 201 });
    }
    const path = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)(\/comments)?$/u.exec(
      url.pathname
    );
    if (path) {
      const item = this.items.find(
        (candidate) =>
          candidate.repository === path[1] &&
          candidate.number === Number(path[2])
      );
      if (item === undefined || item.hidden === true) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      const key = `${item.repository}#${String(item.number)}`;
      const comments = this.#comments.get(key) ?? [];
      if (path[3] === undefined && method === "GET")
        return Response.json(this.#issue(item));
      if (path[3] !== undefined && method === "GET") {
        return Response.json(
          comments.map((comment) => ({
            id: comment.id,
            body: comment.body,
            created_at: comment.at,
            user: { login: comment.login },
          }))
        );
      }
      if (path[3] !== undefined && method === "POST") {
        if (this.#readOnly) {
          return Response.json(
            { message: "Resource not accessible by personal access token" },
            { status: 403 }
          );
        }
        const body = await request.text();
        this.writes.push({ path: url.pathname, body });
        this.#next += 1;
        const said = commentBodySchema.parse(JSON.parse(body));
        comments.push({
          id: this.#next,
          login: "anagomez",
          body: said.body,
          at: "2026-11-11T10:00:00Z",
        });
        this.#comments.set(key, comments);
        return Response.json(
          { id: this.#next, body: said.body },
          { status: 201 }
        );
      }
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  }
}
