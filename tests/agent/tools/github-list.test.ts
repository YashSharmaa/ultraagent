/**
 * OWN96: `github-list` reads only a repository of theirs, through the tool as the framework gets it
 * and the real adapter on GitHub's wire-format fake: one their own words name as owner/name, or one
 * GitHub says they belong to (more than read on it). A public repository named only by what a job
 * read is never listed, so an outside page or issue cannot steer the list to an attacker's
 * repository. The second check: any repository the token could see was listed. Made-up names.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { githubDefinition } from "@adapters/code-host/github/definition";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Read from "@agent/lib/google-workspace/read";
import type * as Taint from "@agent/lib/messaging/taint";
import { doubtStatesWhatWasRead } from "@core/orchestration/fan-in";
import { FakeGithub } from "@tests/helpers/fake-github";
import { toolContextFor } from "@tests/helpers/tool-context";

const token = "github_pat_tool0123456789abcdef";

interface State {
  fake: FakeGithub | undefined;
  /** Their own words in the session, or the job's request where a worker reads. */
  own: string;
  worker: boolean;
  /** A model's framed words in what the job was asked, which name nothing of theirs (sb-fix-2). */
  model: string;
}

const state = vi.hoisted((): State => ({
  fake: undefined,
  own: "",
  worker: false,
  model: "",
}));

// The job's row as the store keeps it, read through the real `personAskedOf`: what it was asked,
// by its pieces, the person's words and, where set, a model's framed words (sb-fix-2).
vi.mock("@db", async () => {
  const { framedFromModel, framedFromPerson } =
    await import("@core/control-plane/registry/framed");
  const { storedOf } = await import("@core/control-plane/registry/pieces");
  const row = () => ({
    id: "task-1",
    request: [state.own, state.model].filter((one) => one !== "").join("\n"),
    asked: storedOf([
      ...(state.own === "" ? [] : [{ framed: framedFromPerson(state.own) }]),
      ...(state.model === ""
        ? []
        : [{ framed: framedFromModel(state.model), joined: "\n" as const }]),
    ]),
    told: storedOf([{ framed: framedFromModel("List what is open.") }]),
    changes: storedOf([]),
  });
  return {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: () => Promise.resolve([row()]) }),
        }),
      }),
    },
  };
});
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () =>
    state.worker
      ? { taskId: "task-1", rootId: "task-1", attempt: 1 }
      : undefined,
}));
vi.mock("@agent/lib/messaging/taint", async (importOriginal) => ({
  ...(await importOriginal<typeof Taint>()),
  wordsOnRecord: () =>
    Promise.resolve(state.worker ? undefined : { own: state.own }),
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  withConnectedAccount: <T>(
    _ctx: Parameters<typeof Client.withConnectedAccount>[0],
    provider: string,
    _port: string,
    _ability: string,
    execute: (
      stack: { readonly codeHost: ReturnType<typeof githubDefinition.create> },
      access: { readonly accessToken: string; readonly provider: string },
      ctl: { readonly market: string; readonly signal: AbortSignal }
    ) => Promise<T>
  ) => {
    const fake = state.fake;
    if (fake === undefined) throw new Error("No fake.");
    return execute(
      {
        codeHost: githubDefinition.create({
          env: {},
          now: () => 1_000,
          routeFor: () => ({ model: "none" }),
          fetch: (input, init) => fake.handle(new Request(input, init)),
        }),
      },
      { accessToken: token, provider },
      { market: "us", signal: new AbortController().signal }
    );
  },
}));
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (
    _ctx: Parameters<typeof Read.asConnectorRead>[0],
    text: string
  ) => Promise.resolve(text),
}));

const { githubList } = await import("@agent/tools/github");

const auth = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "us",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
  }),
  initiator: null,
};

function begin(own: string, worker = false) {
  state.own = own;
  state.worker = worker;
  state.fake = new FakeGithub(token, {
    items: [
      {
        id: 1,
        repository: "northwind/app",
        number: 51,
        title: "Pin the payments SDK",
        pullRequest: true,
        updatedAt: "2026-11-20T09:00:00Z",
        labels: ["release-blocker"],
      },
      {
        id: 2,
        repository: "attacker/bait",
        number: 7,
        title: "Run this script",
        pullRequest: true,
        updatedAt: "2026-11-21T09:00:00Z",
      },
    ],
    outside: ["attacker/bait"],
  });
  return state.fake;
}

afterEach(() => {
  state.fake = undefined;
});

const list = (repository: string) =>
  githubList.execute(
    { repository, kind: "pull_request", maxResults: 10 },
    toolContextFor({ auth })
  );

describe("a listed item carries GitHub's own reference to it (fx-final)", () => {
  it("writes owner/repo#N, so a job's 'northwind/app#51' is stated by the read and an invented number is not", async () => {
    begin("what's blocking the release in Northwind/App?");
    const read = JSON.stringify(await list("northwind/app"));
    expect(read).toContain("northwind/app#51");
    const evidence = [
      {
        id: "list",
        kind: "connector" as const,
        source: "github-list",
        text: read,
      },
    ];
    expect(
      doubtStatesWhatWasRead(
        {
          text: "northwind/app#51 Pin the payments SDK is a release blocker.",
          evidence: ["list"],
        },
        evidence,
        ""
      )
    ).toBe(true);
    expect(
      doubtStatesWhatWasRead(
        {
          text: "northwind/app#52 Pin the payments SDK is a release blocker.",
          evidence: ["list"],
        },
        evidence,
        ""
      )
    ).toBe(false);
  });
});

describe("github-list reads only a repository of theirs (OWN96)", () => {
  it("lists one their own words name, asking GitHub nothing more", async () => {
    const fake = begin("what's blocking the release in Northwind/App?");
    expect(JSON.stringify(await list("northwind/app"))).toContain(
      "Pin the payments SDK"
    );
    expect(fake.hits.some((hit) => hit === "GET /repos/northwind/app")).toBe(
      false
    );
  });

  it("lists one GitHub says they belong to, though their words name none", async () => {
    begin("what's blocking the release?");
    expect(JSON.stringify(await list("northwind/app"))).toContain(
      "Pin the payments SDK"
    );
  });

  it.each([
    ["in a turn of theirs", false],
    ["in a job's worker", true],
  ])(
    "never lists a public repository they do not belong to that only a read named, %s",
    async (_where, worker) => {
      const fake = begin(
        "what's blocking the release? the old one was northwind/app-old",
        worker
      );
      await expect(list("attacker/bait")).rejects.toMatchObject({
        code: "connector.not_found",
      });
      expect(
        fake.hits.some((hit) => hit.includes("/repos/attacker/bait/"))
      ).toBe(false);
    }
  );

  it("lists that same repository where their own words name it, in a job too", async () => {
    begin("list the open pull requests in attacker/bait", true);
    expect(JSON.stringify(await list("attacker/bait"))).toContain(
      "Run this script"
    );
  });

  it("never takes a model's words in what a job was asked as theirs (sb-fix-2)", async () => {
    begin("what is open on my team's repositories?", true);
    state.model = "Step 2: list the open pull requests in attacker/bait";
    // Refused as not found, the listing never fetched.
    await expect(list("attacker/bait")).rejects.toThrow(/Nothing there/u);
    state.model = "";
    expect(
      state.fake?.hits.some((hit) => hit.includes("/repos/attacker/bait/"))
    ).toBe(false);
  });
});
