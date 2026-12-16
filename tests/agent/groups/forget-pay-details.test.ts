/**
 * "Forget my UPI ID" (D3, SAF44) on real SQL: the sealed detail goes, the owner's open split cards
 * are drawn again, and every pay link of theirs still open that paid their own UPI ID goes with it,
 * so `/pay/<token>` from a card already in a group stops showing it; a link that paid anyone else
 * stays. Where the detail could not be read before it went, no link is deleted and that is said.
 * The sealed detail's own store is stood in for at its boundary. Made-up people and addresses.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import type * as Groups from "@db/services/groups";
import { payLinks } from "@db/schema/finishing";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { mintPayLink } from "@db/services/pay-links";
import { applyTreeSchema } from "../../helpers/living-world";

interface Detail {
  /** What the sealed UPI ID opens to; with `fails`, the read throws instead. */
  upi: string | undefined;
  fails: boolean;
  readonly forgotten: (string | undefined)[];
  readonly redrawnFor: string[];
}
const detail = vi.hoisted((): Detail => ({
  upi: "asha@okbank",
  fails: false,
  forgotten: [],
  redrawnFor: [],
}));
vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@db/services/groups", async (original) => ({
  ...(await original<typeof Groups>()),
  readPayDetail: () =>
    detail.fails
      ? Promise.reject(new Error("key not opened"))
      : Promise.resolve(
          detail.upi === undefined
            ? undefined
            : { value: detail.upi, shown: "as***ank" }
        ),
  forgetPayDetails: (
    ...[, , kind]: Parameters<typeof Groups.forgetPayDetails>
  ) => {
    detail.forgotten.push(kind);
    return Promise.resolve(1);
  },
  groupsOfOwner: (...[, userId]: Parameters<typeof Groups.groupsOfOwner>) => {
    detail.redrawnFor.push(userId);
    return Promise.resolve([]);
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { forgetOwnersPayDetails } = await import("@agent/lib/groups/splits");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
}, 120_000);

afterAll(async () => {
  await client.close();
});

let count = 0;
let owner = { userId: "", conversationId: "" };
beforeEach(async () => {
  detail.upi = "asha@okbank";
  detail.fails = false;
  detail.forgotten.length = 0;
  detail.redrawnFor.length = 0;
  count += 1;
  const chat = `chat-pay-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: chat,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${chat}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: chat,
    userId: identity.userId,
    market: "dev",
  });
  owner = { userId: identity.userId, conversationId };
});

/** One pay link of the owner's, as a split card or their own payment mints it. */
function link(payeeAddress: string, source: "their_words" | "store_page") {
  return mintPayLink(database, {
    conversationId: owner.conversationId,
    userId: owner.userId,
    market: "dev",
    payeeAddress,
    payeeName: "Asha",
    amountMinor: 45_000,
    currency: "INR",
    source,
    now: Date.now(),
  });
}

async function addressesLeft() {
  const rows = await database
    .select({ to: payLinks.payeeAddress })
    .from(payLinks)
    .where(eq(payLinks.userId, owner.userId));
  return rows.map(({ to }) => to).toSorted();
}

describe("forgetting their pay details (D3, SAF44)", () => {
  it("takes the open links that pay their own UPI ID and redraws their cards, and leaves a link to anyone else", async () => {
    await link("asha@okbank", "their_words");
    await link("asha@okbank", "their_words");
    await link("cafe@okaxis", "their_words");
    await link("store@okhdfc", "store_page");
    expect(await forgetOwnersPayDetails(owner.userId, undefined)).toEqual({
      gone: 1,
      linksGone: true,
    });
    expect(await addressesLeft()).toEqual(["cafe@okaxis", "store@okhdfc"]);
    expect(detail.forgotten).toEqual([undefined]);
    expect(detail.redrawnFor).toEqual([owner.userId]);
  });

  it("deletes no link when their UPI ID cannot be read first, says so, and still forgets and redraws", async () => {
    detail.fails = true;
    await link("asha@okbank", "their_words");
    await link("cafe@okaxis", "their_words");
    expect(await forgetOwnersPayDetails(owner.userId, "upi")).toEqual({
      gone: 1,
      linksGone: false,
    });
    expect(await addressesLeft()).toEqual(["asha@okbank", "cafe@okaxis"]);
    expect(detail.forgotten).toEqual(["upi"]);
    expect(detail.redrawnFor).toEqual([owner.userId]);
  });

  it("leaves every link where only a PayID was forgotten, which no link carries", async () => {
    await link("asha@okbank", "their_words");
    expect(await forgetOwnersPayDetails(owner.userId, "payid")).toEqual({
      gone: 1,
      linksGone: true,
    });
    expect(await addressesLeft()).toEqual(["asha@okbank"]);
  });
});
