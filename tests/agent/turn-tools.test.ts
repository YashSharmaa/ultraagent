/**
 * The tools one model call may hold (decision EQ90): one grant, read from the call's caller, for
 * the wire and for the framework's own count, so what the framework counts against the compaction
 * line is what that call can use.
 */
import type * as Eve from "eve";
// A test's own stand-in tools, by the registry's raw definition: eve takes a description only as
// the door's brand (registry batch 7b, PRG232).
import { rawDefineTool as defineTool } from "@agent/lib/registry/define";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createComposition } from "@compose/stack";
import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type { LlmPort, RuntimeModelRequest } from "@core/ports/llm";
import { groupTools } from "@core/groups/policy";
import { readParkedTool } from "@core/turn/tool-results";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";

const wire = vi.hoisted(
  (): Pick<
    RuntimeModelRequest,
    "route" | "onlyTools" | "withoutTools" | "inGroup"
  >[] => []
);

function fakeLlm(): AdapterFor<"llm"> {
  const port: LlmPort = {
    decide: () => Promise.reject(new Error("unused")),
    complete: () => Promise.reject(new Error("unused")),
    runtimeModel: (request) => {
      wire.push({
        route: request.route,
        onlyTools: request.onlyTools,
        withoutTools: request.withoutTools,
        inGroup: request.inGroup,
      });
      return Promise.resolve({
        model: {
          specificationVersion: "v4",
          provider: "openai.responses",
          modelId: "fake",
          supportedUrls: {},
          doGenerate: () => Promise.reject(new Error("unused")),
          doStream: () => Promise.reject(new Error("unused")),
        },
        modelContextWindowTokens: 1_000_000,
        reasoning: "none",
        modelOptions: { providerOptions: { openai: { store: false } } },
      });
    },
  };
  return defineAdapter({
    handling: testHandling("llm-a", "llm"),
    create: () => port,
  });
}

vi.mock("eve", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof Eve>())
);
vi.mock("@db/services/messaging", () => ({
  recordTurnProgress: () => Promise.resolve(),
  recordConversationTurnError: () => Promise.resolve(),
}));
vi.mock("@db", () => ({
  db: new Proxy({}, { get: () => () => Promise.resolve([]) }),
}));
vi.mock("@compose/production", () => ({
  productionComposition: createComposition({
    file: testPlane(),
    registry: [fakeLlm()],
    readEnv: () => undefined,
    production: false,
  }),
}));

import agent from "@agent/agent";
import {
  grantHolds,
  holdsATurnOpen,
  offeredOnCall,
  resolveModeTools,
  turnToolGrant,
} from "@agent/lib/turn-tools";

function turn(
  route: "chat" | "tools" | "work",
  extra: { readonly inGroup?: boolean; readonly crisis?: boolean } = {}
) {
  return {
    current: messagingAuth({
      userId: "user-1",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "us",
      route,
      turnKey: `turn-${route}-${String(extra.inGroup)}-${String(extra.crisis)}`,
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      ...extra,
    }),
    initiator: null,
  };
}

/** A research worker's session, with the attributes its task row gives it. */
const worker = {
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user",
    attributes: {
      taskId: "00000000-0000-4000-8000-000000000001",
      rootId: "00000000-0000-4000-8000-000000000001",
      attempt: "1",
      market: "us",
      channel: "telegram",
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      grantedTools: "web_search,web_fetch,run_browser,finish_task",
      kind: "research",
    },
  },
  initiator: null,
};

// What a tool file's map holds is never read here: only its names.
const tool = defineTool({
  description: "A tool.",
  inputSchema: z.object({}),
  execute: () => ({}),
});
const fileTools = {
  web_search: tool,
  "gmail-send": tool,
  run_browser: tool,
  [readParkedTool]: tool,
  split_bill: tool,
};

describe("a call's grant", () => {
  it.each(["chat", "tools", "work"] as const)(
    "on a %s turn holds every tool but those that would keep the turn open",
    (route) => {
      const grant = turnToolGrant(turn(route));
      expect(grant).toEqual({ without: holdsATurnOpen });
      expect(grantHolds(grant, "gmail-send")).toBe(true);
      expect(grantHolds(grant, "plan_errand")).toBe(true);
      for (const held of holdsATurnOpen) {
        expect(grantHolds(grant, held)).toBe(false);
      }
    }
  );

  it("in a group holds only a group's tools (decision GR4)", () => {
    const grant = turnToolGrant(turn("tools", { inGroup: true }));
    expect(grant.only).toEqual(groupTools);
    expect(grantHolds(grant, "split_bill")).toBe(true);
    expect(grantHolds(grant, "eve__skill")).toBe(true);
    expect(grantHolds(grant, "eve__search")).toBe(false);
    expect(grantHolds(grant, "gmail-send")).toBe(false);
  });

  it("during a crisis pause holds nothing at all, in a group or not", () => {
    for (const auth of [
      turn("chat", { crisis: true }),
      turn("tools", { crisis: true, inGroup: true }),
    ]) {
      const grant = turnToolGrant(auth);
      expect(grant).toEqual({ only: [] });
      expect(
        Object.keys(fileTools).filter((name) => grantHolds(grant, name))
      ).toEqual([]);
    }
  });

  it("for a worker is what its task was granted, and reading on in a long result", () => {
    const grant = turnToolGrant(worker);
    expect(grant).toEqual({
      only: [
        "web_search",
        "web_fetch",
        "run_browser",
        "finish_task",
        readParkedTool,
      ],
    });
    // A worker's own browser is not a person's turn kept open.
    expect(grantHolds(grant, "run_browser")).toBe(true);
    expect(grantHolds(grant, "gmail-send")).toBe(false);
  });

  it("for a worker that makes a file adds the design skills' loader, and only then (FDX2)", () => {
    expect(grantHolds(turnToolGrant(worker), "eve__skill")).toBe(false);
    const maker = {
      ...worker,
      current: {
        ...worker.current,
        attributes: {
          ...worker.current.attributes,
          grantedTools: "web_search,make_document,finish_task",
        },
      },
    };
    expect(turnToolGrant(maker)).toEqual({
      only: [
        "web_search",
        "make_document",
        "finish_task",
        "eve__skill",
        readParkedTool,
      ],
    });
  });
});

describe("a tool file's tools for one call", () => {
  it("are the file's own map, untouched, when the grant holds all of it", () => {
    const all = { web_search: tool, "gmail-send": tool };
    expect(offeredOnCall(turn("tools"), all)).toBe(all);
  });

  it("are only what the grant holds, and nothing at all when it holds none", () => {
    expect(Object.keys(offeredOnCall(turn("tools"), fileTools) ?? {})).toEqual([
      "web_search",
      "gmail-send",
      "split_bill",
    ]);
    expect(
      Object.keys(
        offeredOnCall(turn("tools", { inGroup: true }), fileTools) ?? {}
      )
    ).toEqual(["web_search", "split_bill"]);
    expect(offeredOnCall(turn("chat", { crisis: true }), fileTools)).toBeNull();
    expect(offeredOnCall(turn("tools"), null)).toBeNull();
  });

  it("follow the mode first, as `resolveModeValue` does, and then the grant", () => {
    const byMode = {
      interactive: fileTools,
      "task-worker": { web_search: tool, "gmail-send": tool },
    };
    expect(
      Object.keys(
        resolveModeTools({ session: { auth: turn("work") } }, byMode) ?? {}
      )
    ).toEqual(["web_search", "gmail-send", "split_bill"]);
    expect(
      Object.keys(resolveModeTools({ session: { auth: worker } }, byMode) ?? {})
    ).toEqual(["web_search"]);
    expect(
      resolveModeTools(
        { session: { auth: turn("chat", { crisis: true }) } },
        byMode
      )
    ).toBeNull();
  });
});

describe("the wire", () => {
  it.each([
    [
      "a chat turn",
      turn("chat"),
      { onlyTools: undefined, withoutTools: holdsATurnOpen },
    ],
    [
      "a tools turn",
      turn("tools"),
      { onlyTools: undefined, withoutTools: holdsATurnOpen },
    ],
    [
      "a work turn",
      turn("work"),
      { onlyTools: undefined, withoutTools: holdsATurnOpen },
    ],
    [
      "a group turn",
      turn("tools", { inGroup: true }),
      { onlyTools: groupTools, withoutTools: holdsATurnOpen },
    ],
    [
      "a turn in a crisis pause",
      turn("chat", { crisis: true }),
      { onlyTools: [] },
    ],
  ] as const)("carries the same grant on %s", async (_name, auth, expected) => {
    wire.length = 0;
    await evaluateDynamic(
      agent.model,
      dynamicContextFor({
        auth,
        channel: { kind: "channel:simulator", metadata: {} },
        sessionId: "session",
      })
    );
    expect(wire).toHaveLength(1);
    expect(wire[0]?.onlyTools).toEqual(expected.onlyTools);
    expect(wire[0]?.withoutTools).toEqual(
      "withoutTools" in expected ? expected.withoutTools : undefined
    );
  });
});

describe("the model a group's turn is bound to", () => {
  // The room's words ride in a group's turn, so the chain is told, and the founders' own best model,
  // which their market's internal stack names for their chats, never takes it (decision BV1).
  it.each([
    ["a direct chat", turn("chat"), false],
    ["a direct chat's tools turn", turn("tools"), false],
    ["a group's turn", turn("tools", { inGroup: true }), true],
    ["a group's chat turn", turn("chat", { inGroup: true }), true],
  ] as const)("says whether %s is a group's", async (_name, auth, inGroup) => {
    wire.length = 0;
    await evaluateDynamic(
      agent.model,
      dynamicContextFor({
        auth,
        channel: { kind: "channel:simulator", metadata: {} },
        sessionId: "session",
      })
    );
    expect(wire.map((request) => request.inGroup)).toEqual([inGroup]);
  });
});
