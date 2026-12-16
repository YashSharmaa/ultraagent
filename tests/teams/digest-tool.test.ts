/**
 * `meeting-digest` where our client at Google cannot ask for Drive's write yet (decisions WA2, AF1):
 * the tool reads that from the Google connector before it looks up their grant, and answers that
 * filing is not on, with nothing asked of Drive or the notes. Stood in: the turn's routing and the
 * market's stack (whose Google connector lists `files.write` as unaskable), the market switches,
 * their one team, and the connection lookup, which counts what reached it. Made-up people and ids.
 */
import type { ToolContext } from "eve/tools";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Hoisted {
  connected: string[];
  market: string;
  unreadable: boolean;
}
const state = vi.hoisted((): Hoisted => ({
  connected: [],
  market: "us",
  unreadable: false,
}));

vi.mock("@agent/lib/turn-routing", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveTurnRouting: () =>
    Promise.resolve({
      market: state.market,
      asDeployment: false,
      correlationHash: "c".repeat(32),
    }),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      connectorFor: () => ({
        unaskable: () =>
          state.unreadable
            ? Promise.reject(new Error("The connector could not be read."))
            : Promise.resolve(["files.write"]),
      }),
    }),
  },
}));
vi.mock("@agent/lib/commerce/buyer", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  featureOn: (_market: string, feature: string) =>
    feature === "teamsConnector" || feature === "callDigests",
}));
vi.mock("@db/services/teams", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  teamsOf: () =>
    Promise.resolve([{ id: "team-sales", name: "Sales", role: "admin" }]),
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  withConnectedAccount: (
    _ctx: Pick<ToolContext, "session">,
    provider: string
  ) => {
    state.connected.push(provider);
    return Promise.reject(new Error("Nothing should be connected."));
  },
}));

const { callDigest, callDigestSchema } =
  await import("@agent/lib/teams/digest-tool");

const answerSchema = z.looseObject({
  filed: z.boolean(),
  note: z.string().optional(),
});

describe("meeting-digest where Drive's write cannot be asked for (AF1)", () => {
  it("says filing is not on, and asks nothing of Drive or the notes", async () => {
    const context = toolContextFor({
      auth: {
        current: messagingAuth({
          userId: "user-ana",
          channel: "telegram",
          conversationId: "conversation-ana",
          conversation: { channel: "telegram", conversationId: "ana" },
          market: "us",
          route: "tools",
          turnKey: "turn-ana",
          inboundId: 1n,
          subjectHash: "s".repeat(32),
        }),
        initiator: null,
      },
      callId: "call-ana",
    });
    const answer = answerSchema.parse(
      await callDigest.execute(
        callDigestSchema.parse({
          provider: "granola",
          noteId: "not_DigestCall0001",
          account: "Northwind",
          stage: "Pilot",
          owner: "Ana Gomez",
        }),
        context
      )
    );
    expect(answer).toEqual({
      filed: false,
      note: "Filing calls to a team is not on here yet. Say so in a line.",
    });
    expect(state.connected).toEqual([]);
  });

  // Unknown means deny: a connector that cannot say whether Drive's write can be asked for is
  // read as not askable, as `driveAskable` in agent/lib/documents/stores.ts reads it (AFV).
  it("says filing is not on where the connector cannot be read", async () => {
    state.market = "au";
    state.unreadable = true;
    state.connected.length = 0;
    const context = toolContextFor({
      auth: {
        current: messagingAuth({
          userId: "user-ana",
          channel: "telegram",
          conversationId: "conversation-ana",
          conversation: { channel: "telegram", conversationId: "ana" },
          market: "au",
          route: "tools",
          turnKey: "turn-ana-2",
          inboundId: 2n,
          subjectHash: "s".repeat(32),
        }),
        initiator: null,
      },
      callId: "call-ana-2",
    });
    const answer = answerSchema.parse(
      await callDigest.execute(
        callDigestSchema.parse({
          provider: "granola",
          noteId: "not_DigestCall0002",
          account: "Northwind",
          stage: "Pilot",
          owner: "Ana Gomez",
        }),
        context
      )
    );
    expect(answer).toEqual({
      filed: false,
      note: "Filing calls to a team is not on here yet. Say so in a line.",
    });
    expect(state.connected).toEqual([]);
  });
});
