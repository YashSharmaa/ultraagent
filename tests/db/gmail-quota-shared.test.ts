/**
 * Gmail's quota kept by the server's processes together (decisions GQS1 to GQS8), on the real
 * adapter, the real ledger and real Postgres (PGlite, with the repository's migrations), against a
 * fake Gmail that keeps Google's own minute (6,000 units a user, each request priced by Google's
 * table, a 429 with Google's body one past it). Three processes, as the host runs two agent
 * containers and a scheduler, each with its own adapter and clock: a count of 300 messages' headers
 * in one, a second count of the same mailbox in another started within the minute, and a chat
 * turn's read in the third. Before GQS each process believed the account had its whole minute.
 * Every message is made up.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Ctl } from "@core/ports/common";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import { requestWindows } from "@db/schema/request-windows";
import { createQuotaLedger } from "@db/services/quota-ledger";
import { fakeGmailWithLimits } from "@tests/helpers/fake-gmail-limits";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database.delete(requestWindows);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(Date.parse("2026-12-02T03:17:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

const access = { accessToken: "ya29.fake-shared", accountRef: "account-ana" };

/** One process's adapter: its own clock, seconds off the store's, and its own ledger, or none. */
function processOn(
  fake: ReturnType<typeof fakeGmailWithLimits>,
  skewMs: number,
  shared: boolean
) {
  return mailGoogleDefinition.create({
    env: {},
    now: () => Date.now() + skewMs,
    routeFor: () => ({ model: "none" }),
    fetch: fake.fetch,
    quotaLedger: shared
      ? createQuotaLedger(database, { clock: () => Date.now() })
      : undefined,
  });
}

function ctlOf(): Ctl {
  return { market: "us", signal: new AbortController().signal };
}

async function onFakeClock<T>(work: Promise<T>) {
  const settled = work.then(
    (value) => ({ ok: true as const, value }),
    (cause: unknown) => ({ ok: false as const, cause })
  );
  await vi.runAllTimersAsync();
  return settled;
}

/** Two counts and a chat turn's read, each in a process of its own. */
async function countsAndATurn(shared: boolean) {
  const fake = fakeGmailWithLimits({
    messages: 300,
    // Three processes' requests in flight; Google's limit on those is not what this measures.
    concurrent: 12,
    latencyMs: 60,
    unitsPerMinute: 6000,
  });
  const [agentOne, agentTwo, scheduler] = [0, 2500, -1800].map((skew) =>
    processOn(fake, skew, shared)
  );
  if (!agentOne || !agentTwo || !scheduler) throw new Error("no process");
  const count = (port: typeof agentOne) =>
    port.search(
      {
        access,
        text: "in:inbox",
        maxResults: 300,
        headersOnly: true,
        partial: true,
      },
      ctlOf()
    );
  const first = count(scheduler);
  await vi.advanceTimersByTimeAsync(5000);
  const second = count(agentTwo);
  await vi.advanceTimersByTimeAsync(5000);
  const askedAt = Date.now();
  let answeredAt = Number.POSITIVE_INFINITY;
  const turn = agentOne
    .search(
      { access, text: "from:ana", maxResults: 25, headersOnly: true },
      { ...ctlOf(), personWaiting: true }
    )
    .then((found) => {
      answeredAt = Date.now();
      return found;
    });
  const all = await onFakeClock(Promise.all([first, second, turn]));
  return { fake, all, waited: answeredAt - askedAt };
}

describe("Gmail's minute kept by every process of the server (GQS1 to GQS8)", () => {
  it("reads two counts of 300 whole and a chat turn's 25 at once, with no 429 and under Google's minute", async () => {
    const { fake, all, waited } = await countsAndATurn(true);
    expect(all.ok).toBe(true);
    if (!all.ok) return;
    const [first, second, turn] = all.value;
    for (const side of [first, second]) {
      expect(side).toHaveLength(300);
      expect(side.unreadIds).toEqual([]);
    }
    expect(turn.length).toBeGreaterThan(0);
    expect(turn.unreadIds).toEqual([]);
    expect(waited).toBeLessThan(2000);
    expect(fake.limitedCount()).toBe(0);
    expect(fake.peakMinuteUnits()).toBeLessThanOrEqual(6000);
  }, 120_000);

  it("met Google's 429 on the same schedule while each process kept its own minute", async () => {
    const { fake } = await countsAndATurn(false);
    expect(fake.limitedCount()).toBeGreaterThan(0);
  }, 120_000);
});
