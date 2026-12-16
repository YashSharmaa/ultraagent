/**
 * The two commands an operator has for section 13: `cases`, which is the only place a sign of
 * work on patients shows, on a clock, and `imessage setup`, which is the only way "(AI)" reaches
 * the name a phone offers to save on that channel. The real `ctl`, real SQL, and a fake vendor.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { eq } from "drizzle-orm";
import { auditEvents } from "@db/schema/audit";
import { user } from "@db/schema/auth";
import { channelIdentities } from "@db/schema/messaging";
import { complianceCases } from "@db/schema/cases";
import { rightsRequests } from "@db/schema/rights";
import { setAgeStatus } from "@db/services/age";
import { openComplianceCase } from "@db/services/cases";
import {
  findChannelIdentity,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { subjectHash as hashOfSubject } from "@shared/identity/subject-hash";
import {
  fakeLine,
  fakeSubscriptionSecret,
  startFakeLinq,
} from "@tests/helpers/fake-linq";
import type { FakeLinq } from "@tests/helpers/fake-linq";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");
const dayMs = 24 * 60 * 60 * 1000;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(complianceCases);
});

afterAll(async () => {
  await client.close();
});

async function operatorRuns(
  args: readonly string[],
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly fetch?: typeof fetch;
    readonly withoutDatabase?: boolean;
  } = {}
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => options.env?.[name],
    production: false,
    actor: "test-operator",
    database: options.withoutDatabase ? undefined : database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => now,
    fetch: options.fetch,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const aCase = (subjectHash: string, dueInDays: number) =>
  openComplianceCase(database, {
    signal: "clinician",
    subjectHash,
    market: "us",
    channel: "telegram",
    dueAt: new Date(now + dueInDays * dayMs),
  });

describe("pnpm ctl age reverse", () => {
  const stored = "+12065550199";
  async function aMinorOnRecord() {
    const { identity } = await provisionChannelIdentity(database, {
      channel: "imessage",
      externalId: stored,
      market: "us",
      method: "verified_phone",
      syntheticEmail: "age-reverse@channel.invalid",
    });
    await setAgeStatus(database, {
      channel: "imessage",
      externalId: stored,
      status: "minor",
      method: "signal",
    });
    return identity;
  }
  const reverse = [
    "age",
    "reverse",
    "--channel",
    "imessage",
    "--id",
    stored,
    "--reason",
    "They wrote to support: it was about their son.",
  ];
  const standing = async () =>
    (await findChannelIdentity(database, "imessage", stored))?.ageStatus;

  beforeEach(async () => {
    await database.delete(user);
    await database.delete(rightsRequests);
  });

  it("is what lifts a wrong under age, and says what stays paused", async () => {
    await aMinorOnRecord();
    const { code, out } = await operatorRuns(reverse);
    expect(code).toBe(0);
    expect(out).toContain("schedule(s) stay paused");
    expect(await standing()).toBe("unknown");
    const rows = await database.select().from(auditEvents);
    expect(rows.map((row) => [row.type, row.decision])).toContainEqual([
      "age.status_set",
      "reversed",
    ]);
  });

  it("is the only way past a stop that an answer made: a later answer does not lift it", async () => {
    await aMinorOnRecord();
    expect(
      await setAgeStatus(database, {
        channel: "imessage",
        externalId: stored,
        status: "adult",
        method: "self_declare",
      })
    ).toBe(false);
    expect(await standing()).toBe("minor");
  });

  it("gives them a clean slate, so they can correct it in words again", async () => {
    await aMinorOnRecord();
    await database
      .update(channelIdentities)
      .set({ ageCorrectedAt: new Date(now), ageAskedAgainAt: new Date(now) })
      .where(eq(channelIdentities.externalId, stored));
    await operatorRuns(reverse);
    const person = await findChannelIdentity(database, "imessage", stored);
    expect(person?.ageCorrectedAt).toBeNull();
    expect(person?.ageAskedAgainAt).toBeNull();
    expect(person?.ageAskedAt).toBeNull();
  });

  it("erase is an operator's decision, on the ledger, and the next sweep runs it", async () => {
    const identity = await aMinorOnRecord();
    const { code, out } = await operatorRuns([
      "age",
      "erase",
      "--channel",
      "imessage",
      "--id",
      stored,
      "--reason",
      "Asked by a parent, by email.",
    ]);
    expect(code).toBe(0);
    expect(out).toContain("next sweep");
    const [request] = await database.select().from(rightsRequests);
    expect(request).toMatchObject({
      kind: "erase",
      status: "approved",
      userId: identity.userId,
    });
    const rows = await database.select().from(auditEvents);
    expect(rows.map((row) => [row.type, row.decision])).toContainEqual([
      "rights.request_opened",
      "operator",
    ]);
  });

  it("erase says so when nobody is on record", async () => {
    const { code } = await operatorRuns([
      "age",
      "erase",
      "--channel",
      "imessage",
      "--id",
      "+19995550100",
      "--reason",
      "Nobody.",
    ]);
    expect(code).not.toBe(0);
    expect(await database.select().from(rightsRequests)).toEqual([]);
  });

  it("leaves a deletion that has started", async () => {
    const identity = await aMinorOnRecord();
    await database.insert(rightsRequests).values({
      kind: "erase",
      status: "running",
      subjectHash: hashOfSubject("imessage", stored),
      userId: identity.userId,
      channel: "imessage",
      market: "us",
      dueWords: "soon",
      targetAt: new Date(now),
      keepUntil: new Date(now + dayMs),
    });
    await operatorRuns(reverse);
    const [after] = await database.select().from(rightsRequests);
    expect(after?.status).toBe("running");
  });

  it("refuses someone who is not on record as under age, and needs a reason", async () => {
    expect((await operatorRuns(reverse)).code).toBe(1);
    await aMinorOnRecord();
    const { code, err } = await operatorRuns(reverse.slice(0, -2));
    expect(code).toBe(2);
    expect(err).toContain("--reason");
    expect(await standing()).toBe("minor");
  });
});

describe("pnpm ctl cases", () => {
  it("says there are none, and that this is not advice", async () => {
    const { code, out } = await operatorRuns(["cases"]);
    expect(code).toBe(0);
    expect(out).toContain("no cases on record");
    expect(out).toContain("not legal advice");
  });

  it("shows each with its clock, and exits non-zero once one has run out", async () => {
    await aCase("subject-1", 30);
    const fine = await operatorRuns(["cases"]);
    expect(fine.code).toBe(0);
    expect(fine.out).toContain("clinician");
    expect(fine.out).toContain("30 days left");

    await aCase("subject-2", -2);
    const late = await operatorRuns(["cases"]);
    expect(late.code).not.toBe(0);
    expect(late.out).toContain("2 days past its clock");
    expect(late.err).toContain("past their clock");
  });

  it("holds a code and a hash, and nothing that identifies anyone beyond that", async () => {
    await aCase("subject-1", 30);
    const { out } = await operatorRuns(["cases", "--json"]);
    const [row] = z.array(z.looseObject({})).parse(JSON.parse(out));
    expect(Object.keys(row ?? {}).toSorted()).toEqual(
      [
        "channel",
        "closedAt",
        "closedBy",
        "closedReason",
        "dueAt",
        "id",
        "market",
        "openedAt",
        "signal",
        "subjectHash",
      ].toSorted()
    );
  });

  it("opens one per person and signal, however many times they say it", async () => {
    const first = await aCase("subject-1", 30);
    const second = await aCase("subject-1", 30);
    expect(first).toBeTruthy();
    expect(second).toBeUndefined();
  });

  it("closes one only with a reason, and a closed one stays on the list as closed", async () => {
    const id = await aCase("subject-1", 30);
    if (!id) throw new Error("No case.");
    const refused = await operatorRuns(["cases", "close", id]);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("--reason");

    const closed = await operatorRuns([
      "cases",
      "close",
      id,
      "--reason",
      "Reviewed.",
    ]);
    expect(closed.code).toBe(0);
    const { out } = await operatorRuns(["cases"]);
    expect(out).toContain("closed");
    expect(out).not.toContain("days left");
    // A person can come back with the same signal, and that is a new clock.
    expect(await aCase("subject-1", 30)).toBeTruthy();
  });

  it("refuses an id it does not have", async () => {
    const { code, err } = await operatorRuns([
      "cases",
      "close",
      "00000000-0000-4000-8000-000000000000",
      "--reason",
      "Reviewed.",
    ]);
    expect(code).not.toBe(0);
    expect(err).toContain("No open case");
  });

  it("says what to do with no database", async () => {
    const { code, err } = await operatorRuns(["cases"], {
      withoutDatabase: true,
    });
    expect(code).not.toBe(0);
    expect(err).toContain("DATABASE_URL");
  });
});

describe("pnpm ctl imessage webhook", () => {
  const apiKey = "ctl-test-linq-key";
  const env = { LINQ_API_KEY: apiKey, LINQ_PHONE_NUMBER: fakeLine };
  const address = "https://agent.example/webhooks/imessage";
  let linq: FakeLinq;
  let folder: string;
  let envFile: string;

  beforeAll(async () => {
    linq = await startFakeLinq({ apiKey });
    folder = mkdtempSync(join(tmpdir(), "ctl-linq-webhook-"));
    envFile = join(folder, "deployment.env");
    writeFileSync(envFile, "PUBLIC_HOST=agent.example\n");
  });

  afterAll(async () => {
    await linq.close();
    rmSync(folder, { recursive: true, force: true });
  });

  const register = (args: readonly string[]) =>
    operatorRuns(["imessage", "webhook", ...args], { env, fetch: linq.fetch });

  it("refuses an address this deployment does not listen on", async () => {
    const wrong = await register(["--url", "https://agent.example/other"]);
    expect(wrong.code).not.toBe(0);
    expect(wrong.err).toContain("/webhooks/imessage");
    const plain = await register([
      "--url",
      "http://agent.example/webhooks/imessage",
    ]);
    expect(plain.code).not.toBe(0);
    expect(linq.requestsTo("POST", /webhook-subscriptions$/u)).toEqual([]);
  });

  it("changes nothing on a dry run", async () => {
    const { code, out } = await register(["--url", address, "--dry-run"]);
    expect(code).toBe(0);
    expect(out).toContain("version=2026-02-03");
    expect(linq.requestsTo("POST", /webhook-subscriptions$/u)).toEqual([]);
  });

  it("will not make one with nowhere to put a secret it is shown once", async () => {
    const { code } = await register(["--url", address]);
    expect(code).not.toBe(0);
    expect(linq.requestsTo("POST", /webhook-subscriptions$/u)).toEqual([]);
  });

  it("makes it, with every event the channel reads, and writes the secret where a server reads it and nowhere else", async () => {
    const { code, out, err } = await register([
      "--url",
      address,
      "--env-file",
      envFile,
    ]);
    expect(code).toBe(0);
    const [made] = linq.requestsTo("POST", /webhook-subscriptions$/u);
    expect(made?.body).toMatchObject({
      target_url: `${address}?version=2026-02-03`,
      phone_numbers: [fakeLine],
      subscribed_events: [
        "message.received",
        "message.edited",
        "message.sent",
        "message.delivered",
        "message.read",
        "message.failed",
        "reaction.added",
        "reaction.removed",
        "phone_number.status_updated",
      ],
    });
    expect(readFileSync(envFile, "utf8")).toBe(
      `PUBLIC_HOST=agent.example\nLINQ_WEBHOOK_SECRET=${fakeSubscriptionSecret}\n`
    );
    expect(`${out}${err}`).not.toContain(fakeSubscriptionSecret);
  });

  it("leaves the secret it has when the address is already registered", async () => {
    const before = readFileSync(envFile, "utf8");
    const { code, out } = await register([
      "--url",
      address,
      "--env-file",
      envFile,
    ]);
    expect(code).toBe(0);
    expect(out).toContain("already points at");
    expect(readFileSync(envFile, "utf8")).toBe(before);
    expect(linq.requestsTo("POST", /webhook-subscriptions$/u)).toHaveLength(1);
    expect(
      linq.requestsTo("PUT", /webhook-subscriptions\/[^/]+$/u)
    ).toHaveLength(1);
  });
});

describe("pnpm ctl imessage setup", () => {
  const apiKey = "ctl-test-linq-key";
  const env = { LINQ_API_KEY: apiKey, LINQ_PHONE_NUMBER: fakeLine };
  const wanted = `${controlPlane.product.name} (AI)`;
  let linq: FakeLinq;

  beforeAll(async () => {
    linq = await startFakeLinq({ apiKey });
  });

  afterAll(async () => {
    await linq.close();
  });

  const setup = (args: readonly string[] = []) =>
    operatorRuns(["imessage", "setup", ...args], { env, fetch: linq.fetch });
  const cardRequests = () =>
    linq.requests.filter(
      ({ method, path }) => method !== "GET" && path.endsWith("/contact_card")
    );

  it("changes nothing on a dry run, and says what it would do", async () => {
    const { code, out } = await setup(["--dry-run"]);
    expect(code).toBe(0);
    expect(out).toContain(JSON.stringify(wanted));
    expect(cardRequests()).toEqual([]);
  });

  it("puts the name on the card with what it is, and leaves it alone after that", async () => {
    const first = await setup();
    expect(first.code).toBe(0);
    expect(first.out).toContain("contact card: set");
    expect(cardRequests()).toHaveLength(1);
    expect(JSON.stringify(cardRequests()[0])).toContain(wanted);

    const second = await setup();
    expect(second.code).toBe(0);
    expect(second.out).toContain("already set");
    expect(cardRequests()).toHaveLength(1);
  });

  it("refuses with no key or no line, and says which", async () => {
    const noKey = await operatorRuns(["imessage", "setup"], { env: {} });
    expect(noKey.code).not.toBe(0);
    expect(noKey.err).toContain("LINQ_API_KEY");
    const noLine = await operatorRuns(["imessage", "setup"], {
      env: { LINQ_API_KEY: apiKey },
    });
    expect(noLine.code).not.toBe(0);
    expect(noLine.err).toContain("LINQ_PHONE_NUMBER");
  });
});
