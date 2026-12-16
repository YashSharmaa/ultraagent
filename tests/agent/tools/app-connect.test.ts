/**
 * `app-connect` (the apps round; CMCMPTOOLS8): one link, only for an app offered to this person
 * here (cmpconn's offer rule, CMB10: never a Google app, an app of ours only while our own connector
 * is unavailable at `internal`), sent straight into their own chat with the words that name the app
 * and who runs the page (CMB4), and never seen by the model. Anything else sends nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";

interface State {
  minted: unknown;
  sent: { kind: string; text: string }[];
  asked: string[];
  landed: boolean;
}

const state = vi.hoisted((): State => ({
  minted: undefined,
  sent: [],
  asked: [],
  landed: true,
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/turn-stack", () => ({
  requirePort: () => Promise.resolve(),
  turnStack: () => Promise.reject(new Error("not in these tests")),
}));
vi.mock("@agent/lib/apps/connection/connect", () => ({
  appsOfferedTo: () => Promise.resolve([]),
  mintAppLink: (_person: never, app: string) => {
    state.asked.push(app);
    return Promise.resolve(state.minted);
  },
  appLinkText: ({ url }: { url: string }) =>
    `Here's your link to connect Airtable: ${url}\nThe page it opens is run by the service I use to connect apps.`,
}));
vi.mock("@db/services/app-connections", () => ({
  activeAppAccount: () => Promise.resolve(undefined),
  appStatesOf: () => Promise.resolve(new Map()),
  markAppReconnect: () => Promise.resolve(),
}));
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: () => Promise.resolve({}),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  slotApproval: () => ({
    request: () => Promise.resolve("user-approval"),
    prompt: () => "",
  }),
  wasIssued: () => Promise.resolve(false),
  wordsOnRecord: () => Promise.resolve({ own: "" }),
}));
vi.mock("@agent/lib/rights/desk", () => ({
  answerInTurn: (_turn: never, _person: never, kind: string, text: string) => {
    state.sent.push({ kind, text });
    return Promise.resolve(state.landed);
  },
  personFromTurn: () => ({}),
}));

const { appConnect } = await import("@agent/tools/apps");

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

const connect = (
  input: Parameters<typeof appConnect.execute>[0],
  who: NonNullable<Parameters<typeof toolContextFor>[0]>["auth"] = auth
) => appConnect.execute(input, toolContextFor({ auth: who }));

const url = "https://t.example.test/connect/apps/link/one-time";

beforeEach(() => {
  state.sent = [];
  state.asked = [];
  state.landed = true;
  state.minted = {
    ok: true,
    url,
    minutes: 10,
    entry: { app: "airtable", name: "Airtable", connect: ["key"] },
  };
});

describe("app-connect", () => {
  it("sends the link into their own chat with who runs the page, and the model never sees it", async () => {
    const result = await connect({ app: "airtable" });
    expect(state.asked).toEqual(["airtable"]);
    expect(state.sent.map(({ kind }) => kind)).toEqual([
      "connect-app-airtable",
    ]);
    expect(state.sent[0]?.text).toContain("the service I use to connect apps");
    expect(state.sent[0]?.text).toContain(url);
    expect(result).toMatchObject({ said: true });
    expect(JSON.stringify(result)).not.toContain(url);
  });

  it("sends nothing for an app not offered here, a Google app among them", async () => {
    state.minted = { ok: false, reason: "not_offered" };
    const results = await Promise.all(
      ["gmail", "hubspot", "zendesk"].map(async (app) => connect({ app }))
    );
    for (const result of results) expect(result).toMatchObject({ said: false });
    expect(state.sent).toEqual([]);
  });

  it("sends nothing where this deployment has no fixed web address", async () => {
    state.minted = { ok: false, reason: "no_address" };
    expect(JSON.stringify(await connect({ app: "airtable" }))).toContain(
      "fixed web address"
    );
    expect(state.sent).toEqual([]);
  });

  it("makes no link outside a person's own conversation", async () => {
    expect(
      await connect({ app: "airtable" }, { current: null, initiator: null })
    ).toMatchObject({
      said: false,
    });
    expect(state.asked).toEqual([]);
  });

  it("says so when the link did not reach them", async () => {
    state.landed = false;
    expect(await connect({ app: "airtable" })).toMatchObject({ said: false });
  });
});
