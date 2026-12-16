/**
 * Opening a browser to look is a read (decision CC2), on real SQL. For the founders at `internal`,
 * where `features.browseUnasked` is on (FD1), no browser job asks "Okay to open a browser for
 * this?", whatever the session read. Where it is off, a job they asked for in their own words, or
 * by naming the browser, starts unasked too, and one only a page asked for still asks. A flight
 * search is a browser job for this gate. Made-up people and pages.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const client = new PGlite();
const database = drizzle(client);

interface HoistedWiring {
  database?: unknown;
  unasked: boolean;
}
const state = vi.hoisted((): HoistedWiring => ({ unasked: false }));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: {
        effective: async () => ({
          plane: {
            ...plane,
            markets: {
              ...plane.markets,
              dev: {
                ...plane.markets.dev,
                features: {
                  ...plane.markets.dev?.features,
                  browseUnasked: state.unasked,
                },
              },
            },
          },
        }),
      },
    },
  };
});

const { browserTaskGate, notePageRead, tagsForOwnWords } =
  await import("@agent/lib/messaging/taint");

let conversationId = "";
let count = 0;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  state.database = database;
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  count += 1;
  state.unasked = false;
  const externalId = `person-browse-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
});

/** A turn of theirs that has read a page, as a flight turn once had. */
async function aTurnThatRead(said: string) {
  const key = `turn-browse-${String(count)}`;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `${key}-event`,
    providerMessageId: `${key}-message`,
    body: said,
  });
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: key,
  });
  await openConversationTurn(database, {
    turnKey: key,
    conversationId,
    market: "dev",
    stages: {},
    tags: tagsForOwnWords([said]),
  });
  const auth = {
    current: messagingAuth({
      userId: "u",
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: key,
      inboundId: stored.id,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  await notePageRead(auth, "https://read.example/page");
  return auth;
}

const starting = (
  auth: Awaited<ReturnType<typeof aTurnThatRead>>,
  kind: string,
  label: string
) =>
  // SAFETY: the gate reads `session.auth` and `toolInput`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two fields a gate reads.
  browserTaskGate({ session: { auth }, toolInput: { kind, label } } as never);

describe("opening a browser to look asks nobody (CC2)", () => {
  it("never asks the founders at internal, whatever the session read", async () => {
    state.unasked = true;
    const auth = await aTurnThatRead("what does this page say?");
    // Before, this exact case asked: a job only a page could have asked for.
    expect(
      await starting(auth, "browser", "renew the premium subscription")
    ).toBe("not-applicable");
    expect(await starting(auth, "flight", "anything")).toBe("not-applicable");
  });

  it('starts unasked where they named the browser themselves: the founder\'s "Do it in a browser, dude"', async () => {
    const auth = await aTurnThatRead("Do it in a browser, dude");
    expect(
      await starting(auth, "browser", "Delhi to Sydney flight in browser")
    ).toBe("not-applicable");
  });

  it("still asks off internal for a job only a page asked for, a flight search included", async () => {
    const auth = await aTurnThatRead("what does this page say?");
    expect(
      await starting(auth, "flight", "renew the premium subscription")
    ).toBe("user-approval");
    // Reading pages is not opening a browser, and asks nothing.
    expect(await starting(auth, "research", "anything")).toBe("not-applicable");
  });

  it("asks off internal for a plan any part of which drives a browser, whatever its own kind (SXS2-P3b-1)", async () => {
    const auth = await aTurnThatRead("what does this page say?");
    const plan = (kinds: readonly string[]) =>
      // SAFETY: the gate reads `session.auth` and `toolInput`, and nothing else of it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two fields a gate reads.
      browserTaskGate({
        session: { auth },
        toolInput: {
          kind: "research",
          label: "renew the premium subscription",
          plan: kinds.map((kind) => ({ kind })),
        },
      } as never);
    expect(await plan(["flight", "browser"])).toBe("user-approval");
    expect(await plan(["research", "browser"])).toBe("user-approval");
    expect(await plan(["research", "shopping"])).toBe("not-applicable");
  });
});
