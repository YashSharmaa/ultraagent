/**
 * F07's new writes, through the tools as the framework gets them and the real adapters on each
 * vendor's wire-format fake (decisions CWK4 and CWK5): a new GitHub issue, a change to a Linear
 * issue, and a row in a Notion database, with a database's read beside it. Each asks every time,
 * the question names what it goes to as the vendor names it (read under the call's own id) and
 * shows every word, nothing reaches the vendor before the yes, and the yes writes exactly what it
 * showed, once. So 0 writes go without a named approval.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { githubDefinition } from "@adapters/code-host/github/definition";
import { linearDefinition } from "@adapters/issues/linear/definition";
import { notionNotesDefinition } from "@adapters/notes/notion/definition";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import type { JsonObject } from "@core/control-plane/types";
import { actsOf } from "@core/dataflow/acts";
import type { AdapterDeps } from "@core/ports/common";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Read from "@agent/lib/google-workspace/read";
import { FakeGithub } from "@tests/helpers/fake-github";
import { FakeLinear } from "@tests/helpers/fake-linear";
import { FakeNotionDatabase } from "@tests/helpers/fake-notion-database";
import { toolContextFor } from "@tests/helpers/tool-context";

// No database: the slot layer's read of what the session saw fails at once and it still asks.
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const tokens = {
  github: "github_pat_tool0123456789abcdef",
  linear: "lin_api_tool0123456789abcdef",
  notion: "ntn_tool0123456789",
} as const;

interface World {
  github: FakeGithub;
  linear: FakeLinear;
  notion: FakeNotionDatabase;
  /** Each call that reached an account, as provider and ability. */
  calls: string[];
}

function freshWorld(): Omit<World, "calls"> {
  return {
    github: new FakeGithub(tokens.github, {
      items: [
        {
          id: 1,
          repository: "northwind/app",
          number: 42,
          title: "Retry checkout on timeout",
          pullRequest: true,
          reviewRequested: true,
          updatedAt: "2026-11-10T09:00:00Z",
        },
      ],
    }),
    linear: new FakeLinear(tokens.linear, {
      issues: [
        {
          id: "issue-3",
          identifier: "ENG-15",
          title: "Checkout copy review",
          state: "Todo",
          stateType: "unstarted",
          mine: true,
          comments: [],
          updatedAt: "2026-11-09T09:00:00.000Z",
        },
      ],
    }),
    notion: new FakeNotionDatabase({
      databaseId: "0f3c9a1e2b4d4c5e8f6a7b8c9d0e1f2a",
      title: "Deal pipeline",
      columns: [
        { name: "Company", type: "title" },
        { name: "Stage", type: "status" },
      ],
      rows: [{ Company: [{ plain_text: "Acme" }], Stage: { name: "IC" } }],
    }),
  };
}

/** The world a case began, if one did. */
interface Current {
  current: World | undefined;
}
const world = vi.hoisted((): Current => ({ current: undefined }));

function deps(handle: (request: Request) => Promise<Response>): AdapterDeps {
  return {
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => handle(new Request(input, init)),
  };
}

/** Their own accounts at each vendor, as the real adapters on the fakes. */
function stackOf(now: World) {
  return {
    codeHost: githubDefinition.create(
      deps((request) => now.github.handle(request))
    ),
    issues: linearDefinition.create(
      deps((request) => now.linear.handle(request))
    ),
    notes: notionNotesDefinition.create(
      deps(async (request) => {
        const entry = {
          url: request.url,
          method: request.method,
          body: await request.text(),
        };
        return (
          (await now.notion.handle(entry)) ??
          Response.json({ object: "error" }, { status: 404 })
        );
      })
    ),
  };
}

vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  withConnectedAccount: <T>(
    _ctx: Parameters<typeof Client.withConnectedAccount>[0],
    provider: keyof typeof tokens,
    _port: string,
    ability: string,
    execute: (
      stack: ReturnType<typeof stackOf>,
      access: { readonly accessToken: string; readonly provider: string },
      ctl: { readonly market: string; readonly signal: AbortSignal }
    ) => Promise<T>
  ) => {
    const now = world.current;
    if (!now) throw new Error("No world.");
    now.calls.push(`${provider} ${ability}`);
    return execute(
      stackOf(now),
      { accessToken: tokens[provider], provider },
      { market: "us", signal: new AbortController().signal }
    );
  },
}));

// What a read hands a model is noted on the session's own rows, proved in `taint-wiring`.
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (
    _ctx: Parameters<typeof Read.asConnectorRead>[0],
    text: string
  ) => Promise.resolve(text),
}));

const { githubCreateIssue } = await import("@agent/tools/github");
const { linearUpdate } = await import("@agent/tools/linear");
const { notionAddRow, notionDatabaseQuery } =
  await import("@agent/tools/notion");

afterEach(() => {
  world.current = undefined;
});

function begin() {
  world.current = { ...freshWorld(), calls: [] };
  return world.current;
}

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
/** The tool's own approval, asked as the framework asks it: whether, then the question. */
async function question(
  tool: { readonly approval?: object | undefined },
  input: JsonObject,
  callId: string
) {
  const approval = z
    .looseObject({
      request: z.custom<(context: never) => Promise<string | object>>(
        (value) => value instanceof Function
      ),
      prompt: z.custom<
        (call: {
          readonly callId: string;
          readonly input: JsonObject;
        }) => string
      >((value) => value instanceof Function),
    })
    .parse(tool.approval);
  const decision = await approval.request(
    // SAFETY: these policies read `session.auth`, `toolInput` and `callId`, and nothing else of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    { session: { auth }, toolInput: input, callId } as never
  );
  return { decision, asked: approval.prompt({ callId, input }) };
}

const context = () => toolContextFor({ auth });

describe("F07's writes ask with a named approval, and write only what they showed", () => {
  it("every new write is irreversible in the tools table, names its slots and always asks", () => {
    for (const name of [
      "github-create-issue",
      "linear-update",
      "notion-add-row",
    ]) {
      const entry = toolEntryOf(controlPlane, name);
      expect(entry?.effectClass).toBe("irreversible");
      expect(Object.keys(entry?.slots ?? {}).length).toBeGreaterThan(0);
    }
    expect(
      toolEntryOf(controlPlane, "notion-database-query")?.effectClass
    ).toBe("read");
    for (const tool of [githubCreateIssue, linearUpdate, notionAddRow]) {
      expect(tool.approval).toBeDefined();
    }
    // The provenance layer holds back a new issue and a change as sends, as their comments are:
    // whoever follows the issue is told. A Notion row is a write to their own database.
    expect(actsOf("github-create-issue", "irreversible")).toEqual(["send"]);
    expect(actsOf("linear-update", "irreversible")).toEqual(["send"]);
    expect(actsOf("notion-add-row", "irreversible")).toEqual(["write"]);
  });

  it("a new GitHub issue asks naming the repository as GitHub has it, then opens exactly that", async () => {
    const now = begin();
    const input = {
      repository: "Northwind/App",
      title: "Checkout times out on slow networks",
      body: "Seen twice on a 3G phone.",
    };
    const { decision, asked } = await question(
      githubCreateIssue,
      input,
      "call-gh"
    );
    expect(decision).toBe("user-approval");
    expect(asked).toContain(
      "Okay to open this issue in northwind/app on GitHub?"
    );
    expect(asked).toContain("Checkout times out on slow networks");
    expect(asked).toContain("Seen twice on a 3G phone.");
    expect(now.github.writes).toEqual([]);
    const done = await githubCreateIssue.execute(
      { ...input, repository: "northwind/app" },
      context()
    );
    expect(done).toEqual({
      created: true,
      issue: "northwind/app#43",
      link: "https://github.com/northwind/app/issues/43",
    });
    expect(now.github.writes).toHaveLength(1);
    expect(now.calls.at(-1)).toBe("github code.write");
  });

  it("a Linear change asks naming the issue as Linear names it and each change, then makes only those", async () => {
    const now = begin();
    const input = { issueId: "ENG-15", state: "In Progress" };
    const { decision, asked } = await question(linearUpdate, input, "call-ln");
    expect(decision).toBe("user-approval");
    expect(asked).toContain(
      'Okay to change "ENG-15 Checkout copy review" in your Linear?'
    );
    expect(asked).toContain("State: In Progress");
    expect(now.linear.writes).toEqual([]);
    const done = await linearUpdate.execute(input, context());
    expect(done).toMatchObject({
      changed: true,
      key: "ENG-15",
      state: "In Progress",
    });
    expect(now.linear.writes).toEqual([
      {
        operation: "IssueUpdate",
        input: { stateId: "state-progress", issueId: "issue-3" },
      },
    ]);
  });

  it("a Notion row asks naming the database as Notion names it and every value, then adds that row once", async () => {
    const now = begin();
    const read = await notionDatabaseQuery.execute(
      { databaseId: "0f3c9a1e2b4d4c5e8f6a7b8c9d0e1f2a" },
      context()
    );
    expect(JSON.stringify(read)).toContain("Deal pipeline");
    const input = {
      databaseId: "0f3c9a1e2b4d4c5e8f6a7b8c9d0e1f2a",
      values: { Company: "Northwind", Stage: "Sourced" },
    };
    const { decision, asked } = await question(notionAddRow, input, "call-nt");
    expect(decision).toBe("user-approval");
    expect(asked).toContain(
      'Okay to add this row to "Deal pipeline" in your Notion?'
    );
    expect(asked).toContain("Company: Northwind\nStage: Sourced");
    expect(now.notion.writes).toEqual([]);
    const done = await notionAddRow.execute(input, context());
    expect(done).toMatchObject({ added: true });
    expect(now.notion.writes).toHaveLength(1);
    expect(now.calls.filter((call) => call.endsWith(".write"))).toEqual([
      "notion notes.write",
    ]);
  });

  it("asks without a vendor's name where it cannot be read, and still writes nothing before the yes", async () => {
    const now = begin();
    const { decision, asked } = await question(
      linearUpdate,
      { issueId: "ENG-404", title: "Gone" },
      "call-missing"
    );
    expect(decision).toBe("user-approval");
    expect(asked).toContain("Okay to change that issue in your Linear?");
    expect(asked).toContain("Title: Gone");
    expect([
      ...now.github.writes,
      ...now.linear.writes,
      ...now.notion.writes,
    ]).toEqual([]);
  });
});
