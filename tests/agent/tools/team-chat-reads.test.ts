/**
 * The team chat reads in depth, as the model gets them (DCHAT1 to DCHAT6): the real Teams and
 * Slack adapters on fake vendors, through the tools, with what reaches the connector-read choke
 * point captured. A cut answer names its cap, a search keeps no address and hands over the ids a
 * post may name, and a read Teams keeps behind the admin says so in one closed note.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { TeamChatPort } from "@core/ports/team-chat";
import type * as Client from "@agent/lib/google-workspace/client";
import { microsoftTeamsDefinition } from "@adapters/team-chat/microsoft-teams/definition";
import { slackTeamChatDefinition } from "@adapters/team-chat/slack/definition";
import { FakeTeamsGraph } from "@tests/helpers/fake-teams-graph";

const token = ["team", "chat", "reads"].join("-");
// A key-shaped value, built at run time, as a message might carry one.
const slackKey = vi.hoisted(() => ["sk", "proj", "x".repeat(24)].join("-"));
const teamId = "0c4f2e1a-5b6d-4c3e-9a8b-7f6e5d4c3b2a";
const general = "19:general0001@thread.tacv2";
const pipeline = "19:pipeline@thread.v2";

const captured = vi.hoisted(
  (): { text: string; issued: readonly string[] }[] => []
);

vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (
    _ctx: never,
    text: string,
    fields: { readonly issued?: readonly string[] }
  ) => {
    captured.push({ text, issued: fields.issued ?? [] });
    const read: unknown = JSON.parse(text);
    return Promise.resolve(read);
  },
}));

vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => {
  const real = await importOriginal<object>();
  const teams = new FakeTeamsGraph({
    token,
    me: { userId: "u-me", displayName: "Me Person" },
    messagesPerPage: 2,
    chats: [
      {
        id: pipeline,
        chatType: "group",
        topic: "Pipeline",
        members: [
          { userId: "u-me", displayName: "Me Person" },
          { userId: "u-ana", displayName: "Ana Gomez" },
        ],
        messages: Array.from({ length: 5 }, (_, index) => ({
          id: `170000000000${String(index)}`,
          createdDateTime: `2099-01-01T09:0${String(index)}:00.000Z`,
          from: { id: "u-ana", displayName: "Ana Gomez" },
          text: `Renewal note ${String(index)}`,
          mentions: index === 4 ? ["u-me"] : [],
        })),
      },
    ],
    teams: [
      {
        id: teamId,
        displayName: "Sales",
        channels: [{ id: general, displayName: "General" }],
      },
    ],
  });
  const teamsPort: TeamChatPort = microsoftTeamsDefinition.create({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => teams.handle(new Request(input, init)),
  });
  // Slack's search, as `search.messages` answers a user token with `search:read`.
  const slackPort: TeamChatPort = slackTeamChatDefinition.create({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = url.pathname.replace("/api/", "");
      if (method === "auth.test") {
        return Promise.resolve(Response.json({ ok: true, user_id: "UME" }));
      }
      if (method === "users.info") {
        return Promise.resolve(
          Response.json({
            ok: true,
            user: {
              profile: {
                display_name:
                  url.searchParams.get("user") === "UANA"
                    ? "Ana"
                    : url.searchParams.get("user") === "UKEY"
                      ? `Bot ${slackKey}`
                      : "Me",
              },
            },
          })
        );
      }
      // A busy channel, C2 (DLX3, DLX4): 11 threads that moved, the newest with 60 replies, Slack's
      // replies oldest first and 15 a page; a message carrying a key and a card number; and a
      // member whose display name carries a key.
      if (method === "conversations.info") {
        return Promise.resolve(
          Response.json({ ok: true, channel: { id: "C2", name: "deals" } })
        );
      }
      if (method === "conversations.history") {
        return Promise.resolve(
          Response.json({
            ok: true,
            messages: [
              {
                ts: "4070908900.000100",
                user: "UANA",
                text: `Use ${slackKey} and card 4111 1111 1111 1111`,
              },
              ...Array.from({ length: 11 }, (_, index) => ({
                ts: `40709088${String(10 + index)}.000100`,
                user: "UANA",
                text: `Thread ${String(index)}`,
                reply_count: index === 10 ? 60 : 1,
                latest_reply: `40709089${String(10 + index)}.000100`,
              })).toReversed(),
            ],
            has_more: false,
          })
        );
      }
      if (method === "conversations.replies") {
        const parent = url.searchParams.get("ts") ?? "";
        const count = parent === "4070908820.000100" ? 60 : 1;
        const whole = [
          { ts: parent, user: "UANA", text: "Parent" },
          ...Array.from({ length: count }, (_, reply) => ({
            ts: `4070909${String(100 + reply)}.000100`,
            thread_ts: parent,
            user: "UANA",
            text: `Reply ${String(reply)}`,
          })),
        ];
        const from = Number(url.searchParams.get("cursor") ?? "0");
        const more = from + 15 < whole.length;
        return Promise.resolve(
          Response.json({
            ok: true,
            messages: whole.slice(from, from + 15),
            has_more: more,
            response_metadata: { next_cursor: more ? String(from + 15) : "" },
          })
        );
      }
      if (method === "conversations.members") {
        return Promise.resolve(
          Response.json({ ok: true, members: ["UANA", "UKEY"] })
        );
      }
      if (method === "search.messages") {
        return Promise.resolve(
          Response.json({
            ok: true,
            messages: {
              matches: [
                {
                  ts: "4070908800.000100",
                  text: "<@UME> can you send the deck?",
                  user: "UANA",
                  permalink:
                    "https://acme.slack.example/archives/C1/p4070908800000100",
                  channel: { id: "C1", name: "deals" },
                },
              ],
              paging: { pages: 1 },
            },
          })
        );
      }
      return Promise.resolve(
        Response.json({ ok: false, error: "missing_scope" })
      );
    },
  });
  return {
    ...real,
    withConnectedAccount: <T>(
      _ctx: Parameters<typeof Client.withConnectedAccount>[0],
      provider: string,
      _port: string,
      _ability: string,
      execute: (
        stack: { readonly teamChat: TeamChatPort },
        access: ConnectorAccess,
        ctl: Ctl
      ) => Promise<T>
    ) =>
      execute(
        { teamChat: provider === "slack" ? slackPort : teamsPort },
        provider === "slack"
          ? { accessToken: "xoxp-reads", provider: "slack" }
          : { accessToken: token, provider: "microsoft" },
        { market: "dev", signal: new AbortController().signal }
      ),
  };
});

const { teamsRead, teamsSearch } = await import("@agent/tools/teams");
const { slackRead, slackSearch } = await import("@agent/tools/slack");

/** A tool's input schema, as the framework holds it: a zod schema. */
const zodSchema = z.custom<z.ZodType>((value) => value instanceof z.ZodType);
const closedSchema = z.object({ read: z.literal(false), note: z.string() });
const readSchema = z.looseObject({
  messages: z.array(z.looseObject({ text: z.string() })),
});

// SAFETY: these tools read nothing of the context but what the mocked choke points take.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A context the mocks never read.
const ctx = { session: { auth: {} } } as never;

beforeEach(() => {
  captured.length = 0;
});

describe("team chat reads in depth (DCHAT1 to DCHAT6)", () => {
  it("names the cap when a Teams read holds less than everything", async () => {
    const read = await teamsRead.execute(
      {
        conversationId: `chat:${pipeline}`,
        hours: 24 * 90,
        members: false,
        maxResults: 3,
      },
      ctx
    );
    expect(read).toEqual(
      expect.objectContaining({
        more: "Only the newest 3 are here: there are more. Say so, with that number.",
      })
    );
    expect(readSchema.parse(read).messages.map(({ text }) => text)).toEqual([
      "Renewal note 2",
      "Renewal note 3",
      "Renewal note 4",
    ]);
    expect(captured[0]?.issued).toContain(`chat:${pipeline}`);
  });

  it("finds what mentions them in Teams, keeps no address, and hands over the chat it is in", async () => {
    const found = await teamsSearch.execute(
      {
        query: "",
        mentionsMe: true,
        unreadOnly: false,
        maxResults: 30,
      },
      ctx
    );
    expect(found).toEqual({
      messages: [
        expect.objectContaining({
          id: "1700000000004",
          author: "Ana Gomez",
          conversationId: `chat:${pipeline}`,
          mentionsThem: true,
        }),
      ],
      more: null,
    });
    expect(captured[0]?.text).not.toContain("made-up.example");
    expect(captured[0]?.issued).toEqual([`chat:${pipeline}`, "1700000000004"]);
  });

  it("names who is in a Teams chat beside its messages, and says a channel needs the admin", async () => {
    const read = await teamsRead.execute(
      {
        conversationId: `chat:${pipeline}`,
        hours: 24 * 90,
        members: true,
        maxResults: 50,
      },
      ctx
    );
    expect(read).toEqual(
      expect.objectContaining({
        members: ["Me Person", "Ana Gomez"],
        moreMembers: null,
        more: null,
      })
    );
    expect(captured[0]?.text).not.toContain("made-up.example");
    const channel = await teamsRead.execute(
      {
        conversationId: `channel:${teamId}:${general}`,
        hours: 24,
        members: true,
        maxResults: 50,
      },
      ctx
    );
    expect(closedSchema.parse(channel).note).toContain("IT admin's approval");
  });

  it("refuses a search with nothing to look for before any call", () => {
    expect(
      zodSchema
        .parse(teamsSearch.inputSchema)
        .safeParse({ query: " ", maxResults: 5 }).success
    ).toBe(false);
    expect(
      zodSchema
        .parse(slackSearch.inputSchema)
        .safeParse({ query: "", maxResults: 5 }).success
    ).toBe(false);
    expect(
      zodSchema.parse(slackSearch.inputSchema).safeParse({ mentionsMe: true })
        .success
    ).toBe(true);
  });

  it("finds what mentions them in Slack, naming the channel and its link", async () => {
    const found = await slackSearch.execute(
      { query: "", mentionsMe: true, maxResults: 30 },
      ctx
    );
    expect(found).toEqual({
      messages: [
        expect.objectContaining({
          text: "@Me can you send the deck?",
          author: "Ana",
          conversationId: "C1",
          conversationName: "deals",
          link: "https://acme.slack.example/archives/C1/p4070908800000100",
          mentionsThem: true,
        }),
      ],
      more: null,
    });
    expect(captured[0]?.issued).toEqual(["C1", "4070908800.000100"]);
  });
});

describe("team chat reads, the cold check's findings (DLX3 to DLX5)", () => {
  it("names each followed thread's own cut by its replies, and counts the threads not followed", async () => {
    const read = await slackRead.execute(
      {
        conversationId: "C2",
        hours: 24 * 90,
        threads: true,
        members: false,
        maxResults: 50,
      },
      ctx
    );
    const shown = z
      .looseObject({
        more: z.string().nullable(),
        moreThreads: z.string().nullable(),
        threads: z.array(
          z.looseObject({
            replies: z.array(z.looseObject({ text: z.string() })),
            more: z.string().nullable(),
          })
        ),
      })
      .parse(read);
    expect(shown.more).toBeNull();
    expect(shown.threads).toHaveLength(10);
    const long = shown.threads[0];
    expect(long?.replies).toHaveLength(50);
    expect(long?.replies.at(-1)?.text).toBe("Reply 59");
    expect(long?.more).toBe(
      "Only the newest 50 are here: there are more. Say so, with that number."
    );
    expect(shown.threads[1]?.more).toBeNull();
    expect(shown.moreThreads).toBe(
      "1 more thread moved and is not read here. Say so, with that number."
    );
  });

  it("takes keys and card numbers out of every message and every member's name before the model reads them", async () => {
    await slackRead.execute(
      {
        conversationId: "C2",
        hours: 24 * 90,
        threads: false,
        members: true,
        maxResults: 50,
      },
      ctx
    );
    const text = captured[0]?.text ?? "";
    expect(text).toContain("[api key taken out]");
    expect(text).toContain("[card number taken out]");
    expect(text).not.toContain(slackKey);
    expect(text).not.toContain("4111 1111 1111 1111");
    expect(text).toContain("Bot [api key taken out]");
  });

  it("says a search that stopped at its page cap is only part of it", async () => {
    const { cutNote } = await import("@agent/lib/team-chat/shown");
    expect(cutNote("partial", 30)).toBe(
      "Only part of it was looked through: there may be more. Say so."
    );
  });
});
