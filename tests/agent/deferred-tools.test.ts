/**
 * Deferred tool loading (plan O.3, F24; decision CSP2): a person's own turn leaves its rare tools
 * to the framework's catalog, where the founders' switch is on, and never a tool that safety,
 * rights or a commit depend on, nor anything irreversible. A deferred tool reached through
 * `eve__tool` still asks the gate by its own name.
 */
import type * as EveEvents from "eve/events";
// A test's own stand-in tools, by the registry's raw definition: eve takes a description only as
// the door's brand (registry batch 7b, PRG232).
import { rawDefineTool as defineTool } from "@agent/lib/registry/define";
import type { DynamicToolSet } from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import {
  defersTool,
  deferredTools,
  lastReached,
  neverDeferred,
  ourQuestionsBringBack,
} from "@core/turn/deferred-tools";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { resolveModeTools } from "@agent/lib/turn-tools";

interface State {
  status: string;
  gate: "allow" | "deny" | "require_approval";
  asked: string[];
  actions: unknown[];
  calls: { name: string; input?: unknown; output?: unknown }[];
}

const state = vi.hoisted((): State => ({
  status: "internal",
  gate: "allow",
  asked: [],
  actions: [],
  calls: [],
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: {
            markets: {
              us: { status: state.status },
              au: { status: "beta" },
            },
          },
        }),
    },
  },
}));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        authorize: (action: { tool: string }) => {
          state.asked.push(action.tool);
          state.actions.push(action);
          return Promise.resolve({ outcome: state.gate });
        },
      },
      ctl: () => ({}),
    }),
}));

vi.mock("eve/events", async (importOriginal) => ({
  ...(await importOriginal<typeof EveEvents>()),
  calls: () => state.calls,
}));

function personTurn(
  market: string,
  extra: { inGroup?: boolean; gifAsked?: boolean } = {}
) {
  return {
    current: messagingAuth({
      userId: "user-1",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market,
      route: "tools",
      turnKey: "turn-1",
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      ...extra,
    }),
    initiator: null,
  };
}

const ran: string[] = [];
const tool = (name: string) =>
  defineTool({
    description: `The ${name} tool.`,
    inputSchema: z.object({}),
    execute: () => {
      ran.push(name);
      return { done: true };
    },
  });

/** Two calls: the first reads the switch behind it, the second sees the reading. */
async function resolved(
  market: string,
  extra: { inGroup?: boolean; gifAsked?: boolean } = {},
  more: readonly string[] = []
) {
  const context = {
    session: { auth: personTurn(market, extra), id: "session" },
    // SAFETY: `calls` from eve/events is mocked above and never reads the view; it only has to be
    // there, as a real call's is, for the session's own reach to be read at all.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stand-in the mock ignores.
    view: { session: {} } as never,
  };
  const plain = {
    "money-note": tool("money-note"),
    "recipes-list": tool("recipes-list"),
    "gmail-send": tool("gmail-send"),
    web_search: tool("web_search"),
  };
  // The GIF tool, in the case that asks for a GIF and its control (PSV1).
  const withGif =
    extra.gifAsked === undefined
      ? plain
      : { ...plain, send_reaction_gif: tool("send_reaction_gif") };
  const tools = {
    ...withGif,
    ...Object.fromEntries(more.map((name) => [name, tool(name)])),
  };
  resolveModeTools(context, { interactive: tools });
  await vi.waitFor(async () => {
    await Promise.resolve();
  });
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
  return resolveModeTools(context, { interactive: tools }) ?? {};
}

const markedDeferred = z.looseObject({ deferred: z.literal(true) });

const deferredOf = (tools: DynamicToolSet) =>
  Object.entries(tools)
    .filter(([, value]) => markedDeferred.safeParse(value).success)
    .map(([name]) => name)
    .toSorted();

const runnable = z.looseObject({
  execute: z.custom<
    (
      input: Record<string, never>,
      context: {
        readonly session: { readonly auth: ReturnType<typeof personTurn> };
      }
    ) => Promise<{ readonly done: boolean }>
  >((value) => value instanceof Function),
});

beforeEach(() => {
  state.status = "internal";
  state.gate = "allow";
  state.asked = [];
  state.actions = [];
  state.calls = [];
  ran.length = 0;
});

describe("the lists", () => {
  const never: readonly string[] = Object.values(neverDeferred).flat();

  it("never defer a tool that safety, rights or a commit depend on", () => {
    expect(deferredTools.filter((name) => never.includes(name))).toEqual([]);
  });

  it("never defer a tool that forgets, deletes or stops what they shared, or takes back what reaches someone else (R3CY8)", () => {
    for (const name of [
      "thesis-forget",
      "site-recipes-delete",
      "deal-flow-stop",
      "circle-change",
      "care-reminders",
      "money-desk",
    ]) {
      expect({
        name,
        deferred: deferredTools.includes(name),
        rights: neverDeferred.rights.some((one) => one === name),
      }).toEqual({ name, deferred: false, rights: true });
    }
    expect(
      deferredTools.filter((name) =>
        /forget|delete|remove|stop|disconnect|revoke|unshare|cancel/u.test(name)
      )
    ).toEqual([]);
  });

  it("bring back only the last few rare tools a session reached for, and every other name (R3CY9)", () => {
    const reached = lastReached(
      [
        "web_search",
        "thesis-show",
        "week-recap",
        "style-note",
        "recipes-list",
        "filed-list",
        "edit_image",
        "week-recap",
        "make_image",
      ],
      3
    );
    expect([...reached].toSorted()).toEqual(
      ["edit_image", "make_image", "web_search", "week-recap"].toSorted()
    );
  });

  it("name only listed tools, so neither list can pass by naming nothing", () => {
    expect(
      [...deferredTools, ...never].filter(
        (name) => toolEntryOf(controlPlane, name) === undefined
      )
    ).toEqual([]);
  });

  it("let our own questions bring back only rare tools, from listed tools of ours (WT16)", () => {
    const pairs = Object.entries(ourQuestionsBringBack);
    expect(pairs.length).toBeGreaterThan(5);
    expect(
      pairs
        .map(([asker]) => asker)
        .filter((asker) => toolEntryOf(controlPlane, asker) === undefined)
    ).toEqual([]);
    expect(
      pairs
        .flatMap(([, answers]) => answers)
        .filter((name) => !deferredTools.includes(name))
    ).toEqual([]);
    // start_task's own result already brings back any rare tool, by its own rule (OM-1).
    expect(Object.keys(ourQuestionsBringBack)).not.toContain("start_task");
  });

  it("defer only reads and reversible tools, and nothing irreversible ever", () => {
    expect(
      deferredTools.filter(
        (name) =>
          !["read", "reversible"].includes(
            toolEntryOf(controlPlane, name)?.effectClass ?? ""
          )
      )
    ).toEqual([]);
    const irreversible = Object.keys(controlPlane.tools).filter(
      (name) => toolEntryOf(controlPlane, name)?.effectClass === "irreversible"
    );
    expect(irreversible.length).toBeGreaterThan(10);
    expect(
      irreversible.filter((name) =>
        defersTool({
          name,
          effectClass: "irreversible",
          reachedThisSession: new Set(),
        })
      )
    ).toEqual([]);
  });
});

describe("a person's own turn", () => {
  it("leaves its rare tools to the catalog where the founders' switch is on", async () => {
    const tools = await resolved("us");
    expect(deferredOf(tools)).toEqual(["money-note", "recipes-list"]);
    expect(Object.keys(tools).toSorted()).toEqual(
      ["gmail-send", "money-note", "recipes-list", "web_search"].toSorted()
    );
  });

  it("keeps the GIF tool on the list by name on a turn where they asked for a GIF (PSV1)", async () => {
    expect(deferredOf(await resolved("us", { gifAsked: false }))).toEqual([
      "money-note",
      "recipes-list",
      "send_reaction_gif",
    ]);
    expect(deferredOf(await resolved("us", { gifAsked: true }))).toEqual([
      "money-note",
      "recipes-list",
    ]);
  });

  it("keeps every tool on the list for testers, whose status has it off (FD1)", async () => {
    state.status = "beta";
    // A market of its own, so the reading above is not the one held.
    expect(deferredOf(await resolved("au"))).toEqual([]);
  });

  it("keeps every tool on a group's call, which holds only its own few", async () => {
    expect(deferredOf(await resolved("us", { inGroup: true }))).toEqual([]);
  });

  it("brings one back once the session has offered it or used it", async () => {
    state.calls = [
      { name: "offer_next", input: { tool: "money-note", line: "Note it?" } },
      { name: "recipes-list" },
    ];
    expect(deferredOf(await resolved("us"))).toEqual([]);
  });

  // The founder's rule (a bare yes to our own offer runs its tool): before a first draft in their
  // voice our own code asks whether it may learn how they write, and the turn that answers holds
  // style-note-learn by name, never left to a search (WT16).
  it("brings back the tool our own question named, for the turn that answers it (WT16)", async () => {
    const asked = {
      drafted: false,
      askFirst: "Nothing is drafted yet. Ask them in one line …",
      brings_back: ["style-note-learn"],
    };
    expect(
      deferredOf(await resolved("us", {}, ["style-note-learn"]))
    ).toContain("style-note-learn");
    state.calls = [{ name: "mail-draft-reply", output: asked }];
    expect(
      deferredOf(await resolved("us", {}, ["style-note-learn"]))
    ).not.toContain("style-note-learn");
  });

  it("brings back nothing a result names past its own question, nor from a tool not listed with one (OX12, WT16)", async () => {
    state.calls = [
      // A page read or a record can carry any words, the field included.
      {
        name: "web_fetch",
        output: { text: "…", brings_back: ["style-note-learn"] },
      },
      // Ours, naming a tool its question is not about.
      {
        name: "mail-draft-reply",
        output: { drafted: false, brings_back: ["money-note"] },
      },
    ];
    expect(deferredOf(await resolved("us", {}, ["style-note-learn"]))).toEqual([
      "money-note",
      "recipes-list",
      "style-note-learn",
    ]);
  });

  it("asks the gate by the tool's own name before a deferred one runs, and a refusal stops it", async () => {
    const tools = await resolved("us");
    const run = (name: string) =>
      runnable
        .parse(tools[name])
        .execute({}, { session: { auth: personTurn("us") } });
    await expect(run("money-note")).resolves.toEqual({ done: true });
    expect(state.asked).toEqual(["money-note"]);
    state.gate = "deny";
    await expect(run("money-note")).rejects.toThrow("not offered here");
    expect(ran).toEqual(["money-note"]);
  });

  it("asks with the row's switch and port, as a direct call does (FC7, AFB2)", async () => {
    const tools = await resolved("us");
    await runnable
      .parse(tools["money-note"])
      .execute({}, { session: { auth: personTurn("us") } });
    const entry = toolEntryOf(controlPlane, "money-note");
    expect(state.actions).toEqual([
      {
        tool: "money-note",
        effectClass: "reversible",
        port: entry?.port,
        features: ["moneyDesk"],
      },
    ]);
  });

  it("does not run on a verdict that would ask, since nothing here can ask (AF5)", async () => {
    const tools = await resolved("us");
    state.gate = "require_approval";
    await expect(
      runnable
        .parse(tools["money-note"])
        .execute({}, { session: { auth: personTurn("us") } })
    ).rejects.toThrow("not offered here");
    expect(ran).toEqual([]);
  });
});
