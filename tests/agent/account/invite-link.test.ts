/**
 * A sign-up through a founder's invite link (WD6, WD18): the friend's own message proving the number
 * they typed on the visit that carried the link gives the place (`placeThroughVisit`), and nothing
 * else does: nothing for a visit whose link is gone or renewed; nothing from a link whose owner is
 * not a founder now; a place bound to the waitlist's keyed hash of the proven number, counted as the
 * inviter's own against `webPlaces.invitesEach`, and refused where the friend's market may not serve
 * them at the inviter's standing. A founder can make a new link, and nobody else. The stores and the
 * founders' list are faked at their owning modules; the rules are the real ones.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { webPlaces } from "@config/settings";
import type { InviteRefusal } from "@core/beta/invite";
import { subjectHash } from "@shared/identity/subject-hash";
import type * as Ladder from "@core/compliance/ladder";
import type * as Beta from "@db/services/beta";
import type * as PersonalLinks from "@db/services/personal-links";
import type { WebPerson } from "@agent/lib/account/web";

interface Grant {
  readonly numberHash: string;
  readonly market: string;
  readonly issuedBy: string;
  readonly each: number;
  readonly refusal: (taken: number) => InviteRefusal | undefined;
}

interface State {
  owner: string | undefined;
  founder: boolean;
  grants: Grant[];
  standings: Map<string, string>;
  used: number;
  taken: number;
  /** The visits' link hashes asked after, and the links made new. */
  hashes: string[];
  renewed: string[];
}

const state = vi.hoisted((): State => ({
  owner: undefined,
  founder: true,
  grants: [],
  standings: new Map(),
  used: 0,
  taken: 0,
  hashes: [],
  renewed: [],
}));

vi.mock("@core/compliance/ladder", async (original) => ({
  ...(await original<typeof Ladder>()),
  marketStanding: (
    _world: Parameters<typeof Ladder.marketStanding>[0],
    market: string
  ) => ({
    status: state.standings.get(market) ?? "waitlist",
  }),
}));

vi.mock("@db", () => ({ db: {} }));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => Promise.resolve({ plane: controlPlane, signoffs: [] }),
    },
  },
  ledgerKeyring: () => undefined,
}));

vi.mock("@db/services/personal-links", async (original) => ({
  ...(await original<typeof PersonalLinks>()),
  personalLinkOwner: () => Promise.resolve(state.owner),
  inviteLinkOwnerByHash: (
    _db: Parameters<typeof PersonalLinks.inviteLinkOwnerByHash>[0],
    input: { readonly codeHash: string }
  ) => {
    state.hashes.push(input.codeHash);
    return Promise.resolve(state.owner);
  },
  renewPersonalLink: (
    _db: Parameters<typeof PersonalLinks.renewPersonalLink>[0],
    input: { readonly kind: string; readonly userId: string }
  ) => {
    state.renewed.push(`${input.kind}:${input.userId}`);
    return Promise.resolve("inv-nmkjhgfedcba");
  },
}));

vi.mock("@agent/lib/founders", () => ({
  isFounderAccount: () => Promise.resolve(state.founder),
  isListedFounderRef: () => false,
}));

// No waitlist lead's own link is any of these (WLA2): tests/agent/account/lead-link.test.ts has those.
vi.mock("@db/services/waitlist-leads", () => ({
  leadOfOpenLink: () => Promise.resolve(undefined),
  placeThroughLeadLink: () => Promise.resolve({ outcome: "none" }),
}));

vi.mock("@db/services/web-sign-in", () => ({
  firstIdentityOf: () =>
    Promise.resolve({
      channel: "telegram",
      externalId: "42",
      userId: "founder",
      market: "in",
    }),
}));

vi.mock("@db/services/beta", () => ({
  invitesUsedBy: () => Promise.resolve(state.used),
  inviteCounts: () =>
    Promise.resolve({ taken: state.taken, takenByThem: state.used }),
  grantFromInviteLink: (
    _db: Parameters<typeof Beta.grantFromInviteLink>[0],
    input: Grant
  ) => {
    state.grants.push(input);
    return Promise.resolve({ granted: { id: "g1" } });
  },
}));

const { inviteLinkWouldPlace, placeThroughVisit, renewInviteLink } =
  await import("@agent/lib/account/invites");

const code = "inv-abcdefghjkmn";
/** The hash a sign-up page's visit kept of the code it carried. */
const inviteHash = "c".repeat(64);
const number = "+61491570006";
const now = Date.parse("2026-11-26T12:00:00Z");

beforeEach(() => {
  state.owner = "founder";
  state.founder = true;
  state.grants = [];
  state.used = 0;
  state.taken = 0;
  state.standings = new Map([
    ["au", "internal"],
    ["in", "internal"],
  ]);
  state.hashes = [];
  state.renewed = [];
});

describe("a friend's own message proving the number typed on a visit that carried an invite link", () => {
  it("gives nothing for a visit whose link is gone, renewed or no such link", async () => {
    state.owner = undefined;
    expect(await placeThroughVisit({ inviteHash, e164: number, now })).toBe(
      "none"
    );
    expect(state.hashes).toEqual([inviteHash]);
    expect(state.grants).toEqual([]);
  });

  it("gives nothing from a link whose owner is not a founder now (FD2's answer (e))", async () => {
    state.founder = false;
    expect(await placeThroughVisit({ inviteHash, e164: number, now })).toBe(
      "refused"
    );
    expect(state.grants).toEqual([]);
  });

  it("places the proven number, by the waitlist's keyed hash, as the inviter's own", async () => {
    expect(await placeThroughVisit({ inviteHash, e164: number, now })).toBe(
      "granted"
    );
    const [grant] = state.grants;
    expect(grant?.numberHash).toBe(subjectHash("waitlist", number));
    expect(grant?.market).toBe("au");
    expect(grant?.issuedBy).toBe(
      `friends:${subjectHash("telegram", "42").slice(0, 16)}`
    );
    expect(grant?.each).toBe(webPlaces.invitesEach);
  });

  it("is refused where the friend's market may not serve them at the inviter's standing", async () => {
    await placeThroughVisit({ inviteHash, e164: number, now });
    const [grant] = state.grants;
    expect(grant?.refusal(0)).toBeUndefined();
    expect(grant?.refusal(25)).toBe("beta.cap_reached");
    for (const friend of ["waitlist", "beta", "live"]) {
      state.standings.set("au", friend);
      expect(grant?.refusal(0)).toBe("beta.market_closed_to_testers");
    }
  });
});

describe("a founder's new invite link (WD18)", () => {
  it("is made for a founder in place of the old one, and for nobody else", async () => {
    const founder: WebPerson = {
      sessionId: "s1",
      sessionToken: "t1",
      userId: "founder",
      channel: "telegram",
      externalId: "42",
      subjectHash: "f".repeat(32),
      market: "in",
      opening: undefined,
      expiresAt: now + 3_600_000,
      chat: { channel: "telegram", phoneE164: "+919876543210" },
    };
    expect(await renewInviteLink(founder)).toBe(true);
    expect(state.renewed).toEqual(["invite:founder"]);
    state.founder = false;
    expect(await renewInviteLink(founder)).toBe(false);
    expect(state.renewed).toEqual(["invite:founder"]);
  });
});

describe("the sign-up page as a friend types, before Continue", () => {
  it("shows the market open where the link would place the number, writing nothing", async () => {
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(true);
    expect(state.grants).toEqual([]);
  });

  it("shows it as it always is for no link, a link not a founder's, or one used up", async () => {
    expect(
      await inviteLinkWouldPlace({ code: "pc-abcdefghjkmn", e164: number, now })
    ).toBe(false);
    state.founder = false;
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(false);
    state.founder = true;
    state.used = webPlaces.invitesEach;
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(false);
    state.used = 0;
    state.owner = undefined;
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(false);
  });

  it("shows nothing open in a market that may not serve the friend at the inviter's standing, or a full one", async () => {
    state.standings.set("au", "waitlist");
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(false);
    state.standings.set("au", "internal");
    state.taken = 1000;
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(false);
  });
});
