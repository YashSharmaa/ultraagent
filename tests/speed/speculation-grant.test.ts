/**
 * A read done ahead renews no sign-in and writes nothing (decision SXS2-S1-6). On a sign-in due for
 * renewal, or one the vendor turned away, the grant's own reader refuses it with
 * `speculation.renewal` before any row is locked, any token asked for or any row changed, `lapsed`
 * included, and the read never runs; on a sign-in still good, the read runs on it with no renewal;
 * and a person's own call renews as before. Their sealed rows are stood in for at their own
 * service, and the market's gated stack by the one connection a grant reads. Made-up people and
 * tokens only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess, ConnectorGrant } from "@core/ports/connector";
import { readAheadRenewal, readAheadWork } from "@core/speed/speculation/kinds";
import type * as Connectors from "@db/services/connectors";
import type {
  OpenedConnectorAccount,
  renewConnectorAccount,
} from "@db/services/connectors";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  /** When their access token runs out, in epoch ms. */
  expiresAt: number;
  /** Their refresh token, without which a renewal marks the row lapsed. */
  refreshToken: string | undefined;
  /** Rows locked to renew, tokens asked for, and rows a renewal marked lapsed. */
  renewals: number;
  refreshes: number;
  lapsed: number;
}

const world = vi.hoisted((): World => ({
  expiresAt: 0,
  refreshToken: "made-up-refresh",
  renewals: 0,
  refreshes: 0,
  lapsed: 0,
}));

/** Their one Google account, as their sealed row opens, and a renewal as the service makes one. */
vi.mock("@db/services/connectors", async (importOriginal) => {
  const opened = (): OpenedConnectorAccount => ({
    account: "primary",
    accountRef: "made-up-account-ref",
    abilities: ["calendar.read"],
    status: "active",
    market: "us",
    subjectHash: "0123456789abcdef",
    organizationDomain: undefined,
    workInboxCheckedAt: undefined,
    accessToken: "made-up-access-1",
    refreshToken: world.refreshToken,
    accessExpiresAt: world.expiresAt,
  });
  return {
    ...(await importOriginal<typeof Connectors>()),
    readConnectorAccount: () => Promise.resolve(opened()),
    listConnectorAccounts: () => Promise.resolve([]),
    renewConnectorAccount: async (
      _userId: string,
      _provider: string,
      renew: Parameters<typeof renewConnectorAccount>[2]
    ) => {
      world.renewals += 1;
      const held = opened();
      const grant = await renew(held);
      if (grant === undefined) return held;
      if (grant === "lapsed") {
        world.lapsed += 1;
        return { ...held, status: "lapsed" };
      }
      return {
        ...held,
        accessToken: grant.accessToken,
        accessExpiresAt: grant.expiresAt,
      };
    },
  };
});

const { onGoogleAccount } = await import("@agent/lib/google-workspace/client");

type GrantStack = Parameters<typeof onGoogleAccount>[0]["stack"];

/** The one connection a grant reads, which counts each token it is asked for. */
const standIn = {
  connectorFor: () => ({
    refresh: (): Promise<ConnectorGrant> => {
      world.refreshes += 1;
      return Promise.resolve({
        accessToken: "made-up-access-2",
        expiresAt: Date.now() + 3_600_000,
        abilities: ["calendar.read"],
      });
    },
    unaskable: () => Promise.resolve([]),
  }),
};
// SAFETY: the grant's reader asks its stack for one provider's connection, and nothing else.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The one part a grant reads.
const stack = standIn as unknown as GrantStack;

/** A read done ahead's control, as `agent/lib/speculation/run.ts` makes it, or a turn's own. */
function control(ahead: boolean): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: "0123456789abcdef",
    trace: ahead
      ? {
          traceId: "a".repeat(32),
          work: readAheadWork,
          ahead: { kind: "calendar_day", trigger: "triage" },
        }
      : { traceId: "b".repeat(32), turnKey: "turn-1", toolCallId: "call-1" },
  };
}

/** One read of their calendar on the grant, which records the access it was handed. */
function readOn(ahead: boolean, answers: (access: ConnectorAccess) => string) {
  const handed: string[] = [];
  const reading = onGoogleAccount({
    userId: "user-1",
    stack,
    ability: "calendar.read",
    ctl: () => control(ahead),
    execute: (_stack, access) => {
      handed.push(access.accessToken);
      return Promise.resolve().then(() => answers(access));
    },
  });
  return { reading, handed };
}

const soon = () => Date.now() + 30_000;
const later = () => Date.now() + 3_600_000;

beforeEach(() => {
  world.expiresAt = later();
  world.refreshToken = "made-up-refresh";
  world.renewals = 0;
  world.refreshes = 0;
  world.lapsed = 0;
});

describe("a read done ahead on their grant", () => {
  it("is refused on a sign-in due for renewal, locking, asking and writing nothing", async () => {
    world.expiresAt = soon();
    const due = readOn(true, () => "read");
    await expect(due.reading).rejects.toMatchObject({ code: readAheadRenewal });
    // With no refresh token a renewal would mark the row lapsed: on a guess, nothing is marked.
    world.refreshToken = undefined;
    const bare = readOn(true, () => "read");
    await expect(bare.reading).rejects.toMatchObject({
      code: readAheadRenewal,
    });
    expect([world.renewals, world.refreshes, world.lapsed]).toEqual([0, 0, 0]);
    expect([...due.handed, ...bare.handed]).toEqual([]);
  });

  it("is refused where the vendor turned its token away, renewing nothing", async () => {
    const turnedAway = readOn(true, () => {
      throw new PortError("connector.unauthorized", "Made up.");
    });
    await expect(turnedAway.reading).rejects.toMatchObject({
      code: readAheadRenewal,
    });
    expect([world.renewals, world.refreshes]).toEqual([0, 0]);
    expect(turnedAway.handed).toEqual(["made-up-access-1"]);
  });

  it("reads on a sign-in still good, renewing nothing", async () => {
    const good = readOn(true, () => "read");
    expect(await good.reading).toBe("read");
    expect(good.handed).toEqual(["made-up-access-1"]);
    expect([world.renewals, world.refreshes]).toEqual([0, 0]);
  });
});

describe("a person's own call on their grant", () => {
  it("renews a sign-in due for renewal as before, and reads on the new one", async () => {
    world.expiresAt = soon();
    const own = readOn(false, () => "read");
    expect(await own.reading).toBe("read");
    expect(own.handed).toEqual(["made-up-access-2"]);
    expect([world.renewals, world.refreshes]).toEqual([1, 1]);
  });
});
