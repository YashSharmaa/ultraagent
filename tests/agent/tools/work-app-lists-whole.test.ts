/**
 * nx-figures, OWN218 and OWN219: a count of a repository's open issues or of a Linear search's
 * issues stands only where the vendor's own answer proves the list whole, as Gmail's and a
 * calendar's do. GitHub: no `rel="next"` in its Link header, and every open one kept handed over.
 * Linear: its page info says no next page. Anything else, or nothing said, is never all of them.
 * Made-up items through each adapter's own code, with the vendor stood in for at fetch.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { githubDefinition } from "@adapters/code-host/github/definition";
import { linearDefinition } from "@adapters/issues/linear/definition";

const ctl = { market: "au", signal: new AbortController().signal };
const access = { accessToken: "a" };

const deps = (
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
) => ({
  env: { LINEAR_API_KEY: "unused" },
  now: () => 0,
  routeFor: () => ({ model: "none" }),
  fetch,
});

const issue = (number: number) => ({
  id: 1000 + number,
  number,
  title: `Issue ${String(number)}`,
  html_url: `https://github.com/northwind/app/issues/${String(number)}`,
  created_at: "2026-11-30T10:00:00Z",
  labels: [],
});

describe("GitHub's own Link header proves a repository's open list whole (OWN218)", () => {
  const listOf = (link: string | undefined, maxResults = 20) =>
    githubDefinition
      .create(
        deps(() =>
          Promise.resolve(
            Response.json(
              [issue(1), issue(2), issue(3)],
              link === undefined ? {} : { headers: { link } }
            )
          )
        )
      )
      .list(
        { access, repository: "northwind/app", kind: "issue", maxResults },
        ctl
      );

  it("is whole where GitHub names no next page and every open one is handed over", async () => {
    expect(await listOf(undefined)).toMatchObject({ more: false, whole: true });
    expect(
      await listOf('<https://api.github.com/x?page=1>; rel="prev"')
    ).toMatchObject({ whole: true });
  });

  it("is never whole where GitHub names a next page, or fewer are handed over than it kept", async () => {
    expect(
      await listOf('<https://api.github.com/x?page=2>; rel="next"')
    ).toMatchObject({ whole: false });
    expect(await listOf(undefined, 2)).toMatchObject({
      more: true,
      whole: false,
    });
  });
});

describe("GitHub's list says more and whole from the one word GitHub gave (CNX8)", () => {
  /** A page of `count` from GitHub's issues list, all but the first `issues` of them pull requests. */
  const pageOf = (count: number, link: string | undefined, issues = count) =>
    githubDefinition
      .create(
        deps(() =>
          Promise.resolve(
            Response.json(
              Array.from({ length: count }, (_, at) =>
                at < issues
                  ? issue(at + 1)
                  : { ...issue(at + 1), pull_request: { url: "x" } }
              ),
              link === undefined ? {} : { headers: { link } }
            )
          )
        )
      )
      .list(
        { access, repository: "northwind/app", kind: "issue", maxResults: 100 },
        ctl
      );

  it("says no more beside a whole list of exactly one full page, where GitHub names no next page", async () => {
    // The issues list holds pull requests too: a full page of 100, three of them issues, all shown.
    expect(await pageOf(100, undefined, 3)).toMatchObject({
      more: false,
      whole: true,
    });
  });

  it("says more where GitHub names a next page, though the page is short", async () => {
    expect(
      await pageOf(3, '<https://api.github.com/x?page=2>; rel="next"')
    ).toMatchObject({ more: true, whole: false });
  });
});

const node = (n: number) => ({
  id: `i${String(n)}`,
  identifier: `ENG-${String(n)}`,
  title: `Login bug ${String(n)}`,
});

/** Linear's answer to a search: its page info as given, or none written at all. */
const searchAnswer = (
  pageInfo: { readonly hasNextPage: boolean } | undefined
) =>
  pageInfo === undefined
    ? { data: { searchIssues: { nodes: [node(1), node(2)] } } }
    : { data: { searchIssues: { nodes: [node(1), node(2)], pageInfo } } };

const searchWith = (pageInfo: { readonly hasNextPage: boolean } | undefined) =>
  linearDefinition
    .create(deps(() => Promise.resolve(Response.json(searchAnswer(pageInfo)))))
    .search({ access, text: "login", mine: false, maxResults: 20 }, ctl);

describe("Linear's own page info proves a search's issues whole (OWN219)", () => {
  it("is whole where Linear says no next page follows", async () => {
    const found = await searchWith({ hasNextPage: false });
    expect(found).toHaveLength(2);
    expect(found.more).toBe(false);
  });

  it("is never whole where Linear says more follow, or says nothing", async () => {
    expect((await searchWith({ hasNextPage: true })).more).toBe(true);
    expect((await searchWith(undefined)).more).toBeUndefined();
  });

  it("asks Linear for its page info", async () => {
    const asked: string[] = [];
    await linearDefinition
      .create(
        deps((_input, init) => {
          asked.push(z.string().catch("").parse(init?.body));
          return Promise.resolve(
            Response.json({ data: { searchIssues: { nodes: [] } } })
          );
        })
      )
      .search({ access, text: "login", mine: false, maxResults: 20 }, ctl);
    expect(asked.join("")).toContain("pageInfo { hasNextPage }");
  });
});
