/**
 * The public waitlist (decisions JWL1 to JWL14), on the real routes, the real config, the real
 * ledger and real SQL: a name and an email from the app's own form, kept sealed, one row a person,
 * answered as the contract fixes it.
 */
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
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
import controlPlane from "@config/control-plane";
import { auditEvents, telemetryPoints } from "@db/schema/audit";
import { requestWindows } from "@db/schema/request-windows";
import { waitlistLeads } from "@db/schema/waitlist";
import { workspaces, userProfiles } from "@db/schema/workspaces";
import { user } from "@db/schema/auth";
import { eraseSubjectRows } from "@db/services/erasure";
import { readAuditKeyring } from "@db/services/audit/keys";
import { consentWordingDigest } from "@db/services/waitlist";
import {
  countRefusedLeadPost,
  forgetWaitlistLeads,
  joinWaitlistLead,
  leadHashOf,
  openLeadEmail,
  openLeadName,
  purgeWaitlistLeads,
} from "@db/services/waitlist-leads";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";

const pglite = new PGlite();
const testDb = drizzle(pglite);

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));

// What a route leaves to run once it has answered, held here until a test lets it run.
const afterAnswer = vi.hoisted((): (() => Promise<void>)[] => []);
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  after: (task: () => Promise<void>) => {
    afterAnswer.push(task);
  },
}));

/** Run what the routes left until after their answer, as the server does once it has sent it. */
async function settled() {
  for (const task of afterAnswer.splice(0)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they were left.
    await task();
  }
}

const { POST: lead } = await import("@app/waitlist/lead/route");
const { POST: leave } = await import("@app/waitlist/lead/leave/route");

const secret = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
/** The digest a form showing today's consent posts as `agreed` (WLM1). */
const agreedNow = consentWordingDigest(controlPlane.copy.waitlistLead.consent);
const email = "Someone.Lead@Example.com";
const kept = "someone.lead@example.com";
const name = "Avery Quill";

function posted(
  route: "lead" | "leave",
  form: Readonly<Record<string, string>>,
  options: {
    readonly source?: string;
    readonly origin?: string | null;
    readonly json?: boolean;
  } = {}
) {
  const headers = new Headers({
    "content-type": "application/x-www-form-urlencoded",
    "x-forwarded-for": options.source ?? "198.51.100.1",
  });
  const origin =
    options.origin === undefined ? "https://example.com" : options.origin;
  if (origin !== null) headers.set("origin", origin);
  if (options.json === true) headers.set("accept", "application/json");
  const path = route === "lead" ? "lead" : "lead/leave";
  const request = new Request(`https://example.com/waitlist/${path}`, {
    method: "POST",
    headers,
    body: new URLSearchParams(form).toString(),
  });
  return route === "lead" ? lead(request) : leave(request);
}

/** Every text, JSON and array column of every table, read as text, so nothing is missed by name. */
async function everyTextValue() {
  const { rows } = await pglite.query<{
    table_name: string;
    column_name: string;
  }>(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public'
       AND (data_type IN ('text', 'jsonb', 'json', 'character varying') OR data_type = 'ARRAY')`
  );
  const values: string[] = [];
  for (const column of rows) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One small table after another.
    const read = await pglite.query<{ value: string | null }>(
      `SELECT "${column.column_name}"::text AS value FROM "${column.table_name}"`
    );
    values.push(...read.rows.flatMap((row) => (row.value ? [row.value] : [])));
  }
  return values;
}

async function leadRows() {
  return testDb.select().from(waitlistLeads);
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
});

beforeEach(async () => {
  afterAnswer.length = 0;
  await testDb.delete(waitlistLeads);
  await testDb.delete(requestWindows);
  await testDb.delete(telemetryPoints);
  await testDb.delete(auditEvents);
  await testDb.execute(sql`DELETE FROM audit_chain_heads`);
  await testDb.execute(
    sql`TRUNCATE audit_subjects, audit_subject_keys CASCADE`
  );
});

afterAll(async () => {
  await pglite.close();
});

describe("which words a form showed, and the welcome note they name (WLM1, WLM2)", () => {
  it("keeps a post carrying today's digest with that digest, its welcome due at once", async () => {
    const before = Date.now();
    const response = await posted("lead", { name, email, agreed: agreedNow });
    expect(response.headers.get("location")).toBe(
      "/waitlist?result=lead_joined"
    );
    const [row] = await leadRows();
    expect(row?.consentWording).toBe(agreedNow);
    expect(row?.welcomeDueAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(row?.welcomedAt).toBeNull();
    expect(row?.welcomeTries).toBe(0);
  });

  it("keeps a post with no `agreed` under the words before, with no welcome due", async () => {
    await posted("lead", { name, email });
    const [row] = await leadRows();
    expect(row?.consentWording).toBe(
      consentWordingDigest(controlPlane.copy.waitlistLead.consentBefore)
    );
    expect(row?.welcomeDueAt).toBeNull();
  });

  it.each([
    ["the digest of the words before", "before"],
    ["an empty field", ""],
    ["any other value", "0123456789abcdef"],
  ])("refuses %s as invalid, and keeps nothing", async (_what, value) => {
    const agreed =
      value === "before"
        ? consentWordingDigest(controlPlane.copy.waitlistLead.consentBefore)
        : value;
    const response = await posted(
      "lead",
      { name, email, agreed },
      { json: true }
    );
    expect(response.status).toBe(400);
    expect(await leadRows()).toEqual([]);
    expect(await testDb.select().from(auditEvents)).toEqual([]);
  });

  it("never makes a welcomed row due again, and keeps a due row due under the words before", async () => {
    await posted("lead", { name, email, agreed: agreedNow });
    const [due] = await leadRows();
    // Joined again from a page published before: still due, at the same time.
    await posted("lead", { name, email }, { source: "198.51.100.2" });
    const [still] = await leadRows();
    expect(still?.welcomeDueAt).toEqual(due?.welcomeDueAt);
    // The row keeps the words that named the note it is due, not the earlier ones (WLM9).
    expect(still?.consentWording).toBe(agreedNow);
    expect(due?.consentWording).toBe(agreedNow);
    await testDb.execute(
      sql`UPDATE waitlist_leads SET welcomed_at = now(), welcome_due_at = NULL`
    );
    await posted(
      "lead",
      { name, email, agreed: agreedNow },
      { source: "198.51.100.3" }
    );
    const [welcomed] = await leadRows();
    expect(welcomed?.welcomeDueAt).toBeNull();
    expect(welcomed?.welcomedAt).not.toBeNull();
  });
});

describe("joining the public waitlist (JWL5)", () => {
  it("keeps one row, the name and the email sealed, with a digest of the form's words", async () => {
    const response = await posted("lead", {
      name: `  ${name} `,
      email,
      agreed: agreedNow,
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "/waitlist?result=lead_joined"
    );
    const [row, ...rest] = await leadRows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      leadHash: leadHashOf(kept),
      from: "site",
      consentWording: agreedNow,
    });
    expect(row && openLeadEmail(row, secret)).toBe(kept);
    expect(row && openLeadName(row, secret)).toBe(name);
    const days =
      ((row?.expiresAt.getTime() ?? 0) - (row?.consentedAt.getTime() ?? 0)) /
      (24 * 60 * 60 * 1000);
    expect(days).toBe(365);
  });

  it("keeps one row for a second join of the same address, renewed, with the newer name", async () => {
    await posted("lead", { name: "First Name", email });
    const [first] = await leadRows();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const again = await posted("lead", {
      name: "Second Name",
      email: email.toLowerCase(),
    });
    expect(again.headers.get("location")).toBe("/waitlist?result=lead_joined");
    const rows = await leadRows();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row && openLeadName(row, secret)).toBe("Second Name");
    expect(row?.expiresAt.getTime()).toBeGreaterThan(
      first?.expiresAt.getTime() ?? Infinity
    );
  });

  it("holds the name and the email in no text column of any table, ledger and counters included", async () => {
    await posted("lead", { name, email });
    await posted("leave", { email }, { origin: "https://example.com" });
    await posted("lead", { name, email });
    const values = (await everyTextValue()).join("\n").toLowerCase();
    // The scan reached the list's own row and the ledger's, so an empty read proves nothing here.
    expect(values).toContain(leadHashOf(kept));
    expect(values).toContain("waitlist_site");
    expect(values).not.toContain(kept);
    expect(values).not.toContain("someone.lead");
    expect(values).not.toContain("avery");
    expect(values).not.toContain("quill");
  });

  it("records the consent and the join on the ledger, by the row's hash, with neither in it", async () => {
    await posted("lead", { name, email });
    const events = await testDb.select().from(auditEvents);
    expect(events.map((event) => event.type).toSorted()).toEqual([
      "consent.recorded",
      "gate.waitlist_joined",
    ]);
    expect(events.every((event) => event.channel === "waitlist_site")).toBe(
      true
    );
    const joined = events.find(
      (event) => event.type === "gate.waitlist_joined"
    );
    expect(joined?.reasonCode).toBe("lead");
  });

  it("counts a join on waitlist.lead by its result alone", async () => {
    await posted("lead", { name, email });
    const points = await testDb.select().from(telemetryPoints);
    expect(points.map((point) => [point.name, point.labels])).toEqual([
      ["waitlist.lead", { result: "joined" }],
    ]);
  });
});

describe("what keeps nothing (JWL5, JWL6)", () => {
  /** Nothing of the person kept; a refused post's count alone, where `counted` names it (WLA12). */
  async function nothingKept(counted: readonly string[] = []) {
    expect(await leadRows()).toEqual([]);
    expect(await testDb.select().from(auditEvents)).toEqual([]);
    expect(
      (await testDb.select().from(telemetryPoints)).map((point) => [
        point.name,
        point.labels,
      ])
    ).toEqual(counted.map((result) => ["waitlist.lead", { result }]));
  }

  it("answers the trap field exactly as a join, and keeps nothing at all", async () => {
    const trapped = await posted("lead", {
      name,
      email,
      website: "https://spam.example.com",
    });
    expect(trapped.status).toBe(303);
    expect(trapped.headers.get("location")).toBe(
      "/waitlist?result=lead_joined"
    );
    const asJson = await posted(
      "lead",
      { name, email, website: "x" },
      { json: true }
    );
    expect(asJson.status).toBe(200);
    expect(await asJson.json()).toEqual({ result: "joined" });
    await nothingKept();
    expect(await testDb.select().from(requestWindows)).toEqual([]);
  });

  it.each([
    ["an email that is not one", { name, email: "not an email" }],
    ["no email", { name }],
    ["no name", { email }],
    ["a blank name", { name: "   ", email }],
    ["a name past 80 characters", { name: "A".repeat(81), email }],
    ["a name with a link", { name: "Visit https://example.com", email }],
    ["a name with a web address", { name: "www.example", email }],
    ["a name with a domain", { name: "Avery example.com", email }],
    ["a name with an address", { name: "avery@example.com", email }],
    ["a name that turns text around", { name: "Avery\u202EQuill", email }],
  ])("refuses %s as invalid", async (_what, form) => {
    const response = await posted("lead", form);
    expect(response.headers.get("location")).toBe(
      "/waitlist?result=lead_invalid"
    );
    const json = await posted("lead", form, { json: true });
    expect(json.status).toBe(400);
    expect(await json.json()).toEqual({ result: "invalid" });
    // Kept nothing of the person; each refused post counted by its result alone (WLA12).
    await nothingKept(["invalid", "invalid"]);
  });

  it.each(["A.Smith", "St.John Rivers", "Dr.Who", "Zoë Ångström-Ruiz"])(
    "keeps the name %s, a capital after a dot being a name's",
    async (typed) => {
      const response = await posted("lead", { name: typed, email });
      expect(response.headers.get("location")).toBe(
        "/waitlist?result=lead_joined"
      );
    }
  );

  it("keeps a name of exactly 80 characters", async () => {
    const response = await posted("lead", { name: "é".repeat(80), email });
    expect(response.headers.get("location")).toBe(
      "/waitlist?result=lead_joined"
    );
  });

  it("refuses another site's post, and one that names no origin, with 403 and nothing kept", async () => {
    for (const origin of [
      "https://evil.example.net",
      "https://ultraagenthq.com",
      null,
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
      const response = await posted("lead", { name, email }, { origin });
      expect(response.status).toBe(403);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
    await nothingKept();
    expect(await testDb.select().from(requestWindows)).toEqual([]);
  });

  it("takes a post from the app's own page", async () => {
    const response = await posted(
      "lead",
      { name, email },
      { origin: "https://example.com" }
    );
    expect(response.headers.get("location")).toBe(
      "/waitlist?result=lead_joined"
    );
  });

  it("stops a source past its limit as busy, 429 to a script, and keeps nothing for that try", async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each is counted before the next.
      await posted(
        "lead",
        { name, email: `person${String(attempt)}@example.com` },
        { source: "198.51.100.9" }
      );
    }
    const before = await leadRows();
    expect(before).toHaveLength(10);
    const redirected = await posted(
      "lead",
      { name, email },
      { source: "198.51.100.9" }
    );
    expect(redirected.headers.get("location")).toBe(
      "/waitlist?result=lead_busy"
    );
    const json = await posted(
      "lead",
      { name, email },
      { source: "198.51.100.9", json: true }
    );
    expect(json.status).toBe(429);
    expect(await json.json()).toEqual({ result: "busy" });
    expect(await leadRows()).toHaveLength(10);
    // Each post past the limit counted as `limited`, by its result alone (WLA12).
    expect(
      (await testDb.select().from(telemetryPoints))
        .filter((point) => point.labels.result === "limited")
        .map((point) => point.name)
    ).toEqual(["waitlist.lead", "waitlist.lead"]);
  });

  it("counts refused posts only inside their hourly allowance, and the answer never changes (WLA12)", async () => {
    const at = Date.parse("2026-12-12T10:00:00Z");
    const counts: boolean[] = [];
    for (let post = 0; post < 4; post += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each is counted before the next.
      const counted = await countRefusedLeadPost(testDb, {
        result: "invalid",
        at,
        perHour: 2,
      });
      counts.push(counted);
    }
    expect(counts).toEqual([true, true, false, false]);
    // M3 (WLA22): past the allowance the window row is no longer updated, and no 'everyone' row is
    // kept beside the two results' own.
    expect(
      (await testDb.select().from(requestWindows)).map((row) => [
        row.door,
        row.source,
        row.used,
      ])
    ).toEqual([["waitlist_lead_refused", "invalid", 2]]);
    // The other result has an allowance of its own, and the next hour starts afresh.
    expect(
      await countRefusedLeadPost(testDb, { result: "limited", at, perHour: 2 })
    ).toBe(true);
    expect(
      await countRefusedLeadPost(testDb, {
        result: "invalid",
        at: at + 60 * 60 * 1000,
        perHour: 2,
      })
    ).toBe(true);
    const points = await testDb.select().from(telemetryPoints);
    expect(
      points
        .map((point) => point.labels.result ?? "")
        .toSorted((left, right) => left.localeCompare(right))
    ).toEqual(["invalid", "invalid", "invalid", "limited"]);
    // Past the allowance, the form still answers as it always does.
    const answers = await Promise.all(
      [0, 1, 2].map(async () => {
        const json = await posted("lead", { name }, { json: true });
        return [json.status, await json.json()] as const;
      })
    );
    expect(answers).toEqual([0, 1, 2].map(() => [400, { result: "invalid" }]));
  });

  it("counts one IPv6 network as one source, however many addresses it posts from", async () => {
    for (let host = 0; host < 10; host += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each is counted before the next.
      await posted(
        "lead",
        { name, email: `net${String(host)}@example.com` },
        { source: `2001:db8:7:9::${host.toString(16)}` }
      );
    }
    const another = await posted(
      "lead",
      { name, email },
      { source: "2001:0db8:0007:0009:ffff:1:2:3", json: true }
    );
    expect(another.status).toBe(429);
    const elsewhere = await posted(
      "lead",
      { name, email },
      { source: "2001:db8:7:a::1", json: true }
    );
    expect(elsewhere.status).toBe(200);
  });

  it("has room past the number waitlist's hour for everyone, on a list of its own", async () => {
    const windowMs = 60 * 60 * 1000;
    await testDb.insert(requestWindows).values({
      door: "waitlist_lead",
      source: "everyone",
      windowStart: new Date(Math.floor(Date.now() / windowMs) * windowMs),
      used: 300,
    });
    const response = await posted("lead", { name, email }, { json: true });
    expect(response.status).toBe(200);
    expect(await leadRows()).toHaveLength(1);
  });
});

describe("the answer the contract fixes (JWL7)", () => {
  it("answers a script with JSON, readable by this deployment's own origin alone, never cached", async () => {
    const response = await posted("lead", { name, email }, { json: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "joined" });
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://example.com"
    );
    expect(response.headers.get("vary")).toBe("Origin");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it("answers an address already on the list exactly as a new one", async () => {
    const first = await posted("lead", { name, email }, { json: true });
    const second = await posted("lead", { name, email }, { json: true });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await second.json()).toEqual(await first.json());
    const third = await posted("lead", { name, email });
    expect(third.headers.get("location")).toBe("/waitlist?result=lead_joined");
  });

  it("answers a browser with scripts off with a 303 to the app's own page, and no body", async () => {
    const response = await posted("lead", { name, email });
    expect(response.status).toBe(303);
    expect(await response.text()).toBe("");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("leaving, and the sweep (JWL8)", () => {
  it("takes an email off, says the same for one never there, and the ledger keeps the consent ended", async () => {
    await posted("lead", { name, email });
    const left = await posted("leave", { email: kept });
    expect(left.headers.get("location")).toBe("/waitlist?result=lead_left");
    await settled();
    expect(await leadRows()).toEqual([]);
    const never = await posted("leave", { email: "nobody@example.com" });
    expect(never.headers.get("location")).toBe("/waitlist?result=lead_left");
    await settled();
    const events = await testDb.select().from(auditEvents);
    expect(
      events
        .filter((event) => event.type === "consent.revoked")
        .map((event) => [event.channel, event.reasonCode])
    ).toEqual([["waitlist_site", "lead_left"]]);
  });

  // F6 (WLA37): a join before WLA20 kept an address with a trailing dot, which the stricter reading
  // no longer takes, so the person could not take it off the list themselves.
  it("takes off an entry kept with a trailing dot before WLA20, by the address without it, and so does an erasure", async () => {
    const dotted = async () =>
      joinWaitlistLead(testDb, {
        email: `${kept}.`,
        name,
        consentWording: consentWordingDigest(
          controlPlane.copy.waitlistLead.consent
        ),
        welcome: false,
        now: Date.now(),
        secretEncryptionKey: secret,
        keyring: readAuditKeyring(readEnvironmentVariable, false).keyring,
      });
    await dotted();
    expect((await leadRows()).map((row) => row.leadHash)).toEqual([
      leadHashOf(`${kept}.`),
    ]);
    await posted("leave", { email });
    await settled();
    expect(await leadRows()).toEqual([]);
    await dotted();
    expect(await forgetWaitlistLeads(testDb, [email])).toBe(1);
    expect(await leadRows()).toEqual([]);
  });

  // Whether the address was there shows neither in the answer nor in the time it takes (R3).
  it("answers before the leave is done, doing the same before it whether or not the address was there", async () => {
    await posted("lead", { name, email });
    const listed = await posted("leave", { email: kept }, { json: true });
    expect(await listed.json()).toEqual({ result: "left" });
    expect(await leadRows()).toHaveLength(1);
    expect(afterAnswer).toHaveLength(1);
    const never = await posted(
      "leave",
      { email: "nobody@example.com" },
      { json: true }
    );
    expect(await never.json()).toEqual({ result: "left" });
    expect(afterAnswer).toHaveLength(2);
    await settled();
    expect(await leadRows()).toEqual([]);
    expect(
      (await testDb.select().from(telemetryPoints)).filter(
        (point) => point.labels.result === "left"
      )
    ).toHaveLength(1);
  });

  it("refuses what is not an email in words of its own, and another site's form", async () => {
    const bad = await posted("leave", { email: "someone@example" });
    expect(bad.headers.get("location")).toBe(
      "/waitlist?result=lead_leaveInvalid"
    );
    const json = await posted(
      "leave",
      { email: "someone@example" },
      { json: true }
    );
    expect(json.status).toBe(400);
    expect(await json.json()).toEqual({ result: "invalid" });
    const elsewhere = await posted(
      "leave",
      { email },
      { origin: "https://evil.example.net" }
    );
    expect(elsewhere.status).toBe(403);
  });

  it("goes past its date, and nothing else does", async () => {
    await posted("lead", { name, email });
    await posted("lead", { name, email: "kept@example.com" });
    await testDb.execute(
      sql`UPDATE waitlist_leads SET expires_at = now() - interval '1 second' WHERE lead_hash = ${leadHashOf(kept)}`
    );
    expect(await purgeWaitlistLeads(testDb, Date.now())).toBe(1);
    const rows = await leadRows();
    expect(rows.map((row) => row.leadHash)).toEqual([
      leadHashOf("kept@example.com"),
    ]);
  });
});

// The consent says leaving is any time, so the policy names the page where it is done (W2).
describe("where the privacy policy says to leave", () => {
  it("names the app's own waitlist page, which has the leave form", async () => {
    const { publicPages } = await import("@config/public-pages");
    const said = JSON.stringify(publicPages.policies.privacy);
    // The deployment's own page, named without a host, so no deployment sends people elsewhere.
    expect(said).toContain(
      "take your email off the list on this service's /waitlist page."
    );
    expect(said).not.toContain("ultraagenthq.com/waitlist");
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("app/waitlist/page.tsx", "utf8")).toContain(
      'action="/waitlist/lead/leave"'
    );
  });
});

describe("a deletion of an account (JWL9)", () => {
  it("takes a lead left under an email the account knows them by, and nobody else's", async () => {
    await posted("lead", { name, email });
    await posted("lead", { name: "Other Person", email: "other@example.com" });
    await testDb.insert(user).values({
      id: "lead-user",
      name: "n",
      email: "lead-user@channel.invalid",
    });
    await testDb.insert(workspaces).values({ id: "lead-space" });
    await testDb.insert(userProfiles).values({
      workspaceId: "lead-space",
      email: "  Someone.Lead@example.com ",
    });
    await eraseSubjectRows(testDb, {
      userId: "lead-user",
      workspaceId: "lead-space",
      subjectHashes: [],
      market: "us",
      now: new Date(),
      messageFloor: undefined,
      traceFloor: undefined,
      keyring: undefined,
    });
    expect((await leadRows()).map((row) => row.leadHash)).toEqual([
      leadHashOf("other@example.com"),
    ]);
  });
});
