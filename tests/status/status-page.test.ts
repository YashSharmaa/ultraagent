/**
 * Our own status page (decisions MS2 to MS8), on the real job, the real routes, the real control
 * plane and real SQL, with a fake clock and a fake email port in the port's own shape. The model
 * calls our telemetry saw start failing, an incident opens as investigating at five minutes and
 * not before, the founders' list hears first with the check's code, the public list hears only
 * once it confirmed, the incident moves to monitoring when the calls pass and closes itself after
 * 30 minutes healthy, the feed says all of it with no operator in it, and one click leaves.
 */
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { createStatusJobs, signupProbe } from "@compose/status";
import controlPlane from "@config/control-plane";
import type { AgentMailOutgoing } from "@core/ports/agent-mail";
import { telemetrySpans } from "@db/schema/audit";
import { statusIncidents, statusSubscribers } from "@db/schema/status";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { requestStatusEmails, statusQueries } from "@db/services/status";
import { consentWordingDigest } from "@db/services/waitlist";
import { readEverySignoff } from "@tests/helpers/compliance";

const pglite = new PGlite();
const database = drizzle(pglite);
vi.mock("@db", () => ({
  get db() {
    return database;
  },
}));

const { POST: subscribe } = await import("@app/status/subscribe/route");
const { POST: confirm } =
  await import("@app/status/confirm/[token]/open/route");
const { POST: leave } = await import("@app/status/leave/[token]/open/route");
const { GET: feed } = await import("@app/status/v1/route");
const { GET: publicPage } = await import("@app/status/route");

// The page's form posts to /status/subscribe, whose check (`app/_lib/public-form.ts`) refuses
// `Origin: null`, which a browser sends from a page under `no-referrer` (cold audit 80).
describe("the public status page's referrer", () => {
  it("is sent to its own origin, so the form on it is not refused as coming from nowhere", async () => {
    const response = await publicPage(
      new Request("https://example.com/status")
    );
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
  });
});

// The job checks every component in service each minute, thirteen since KI1 where it was six, on
// real SQL: a case that walks several minutes is about a second alone, and went past the 5 s default
// in two of three runs beside the other builders' suites, so each has the time its minutes take
// (decision B2Y2). No assertion changed.
vi.setConfig({ testTimeout: 15_000 });

/* oxlint-disable eslint/no-await-in-loop -- A fake clock moves one minute at a time, in order. */
const minute = 60_000;
// From now on, as the routes' own clock is: what they confirm comes before what this job posts.
let clock = Math.ceil(Date.now() / minute) * minute;
const sent: AgentMailOutgoing[] = [];
const logged: string[] = [];
let mailDown = false;

const composition = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  production: false,
  now: () => clock,
  readSignoffs: readEverySignoff,
  readEnv: (name) =>
    ({
      OPENAI_API_KEY: "test-key",
      SIMULATOR_WEBHOOK_SECRET: "test-secret",
    })[name],
  fetch: () => Promise.resolve(new Response(null, { status: 204 })),
});

const jobs = createStatusJobs({
  queries: statusQueries(database),
  file: controlPlane,
  world: () => composition.world(),
  mail: () =>
    Promise.resolve({
      adapter: "resend",
      port: {
        domain: () => "mail.example",
        send: (mail: AgentMailOutgoing) => {
          if (mailDown) return Promise.reject(new Error("vendor down"));
          sent.push(mail);
          return Promise.resolve({ id: `sent-${String(sent.length)}` });
        },
      },
    }),
  origin: () => "https://example.com",
  secretKey: async () => (await getInstallationSecrets()).secretEncryptionKey,
  now: () => clock,
  log: (line) => logged.push(line),
});

/** This minute's model calls as our telemetry would hold them. */
async function modelCalls(ok: number, failed: number) {
  const rows = [
    ...Array.from({ length: ok }, () => "ok"),
    ...Array.from({ length: failed }, () => "failed"),
  ].map((outcome, at) => ({
    traceId: randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
    name: "model.call",
    startedAt: new Date(clock - at),
    durationMs: 900,
    outcome,
    attributes: { port: "llm", adapter: "openai", market: "dev" },
  }));
  if (rows.length > 0) await database.insert(telemetrySpans).values(rows);
}

async function aMinute(ok: number, failed: number) {
  clock += minute;
  await modelCalls(ok, failed);
  return jobs.tick();
}

const posted = (path: string, form: Readonly<Record<string, string>>) =>
  new Request(`https://example.com${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://example.com",
      "x-forwarded-for": "198.51.100.7",
    },
    body: new URLSearchParams(form).toString(),
  });

const linkIn = (mail: AgentMailOutgoing | undefined, path: string) => {
  const found = new RegExp(
    `https://example\\.com/status/${path}/([^\\s]+)`,
    "u"
  ).exec(mail?.text ?? "")?.[1];
  if (!found) throw new Error(`No ${path} link in: ${String(mail?.text)}`);
  return found;
};

const incidents = () => database.select().from(statusIncidents);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await pglite.close();
});

describe("the status page backend, on a fake clock", () => {
  it("sends nobody anything before they confirm, and one confirmation each", async () => {
    await requestStatusEmails(database, {
      email: "founder@example.com",
      list: "operators",
      consentWording: consentWordingDigest("x"),
      secretEncryptionKey: (await getInstallationSecrets()).secretEncryptionKey,
      now: clock,
    });
    const asked = await subscribe(
      posted("/status/subscribe", {
        email: "Reader@Example.com",
        consent: "yes",
      })
    );
    expect(asked.headers.get("location")).toBe("/status?result=sent");
    // The same form again changes nothing and sends nothing more.
    await subscribe(
      posted("/status/subscribe", {
        email: "reader@example.com",
        consent: "yes",
      })
    );
    const refused = await subscribe(
      posted("/status/subscribe", { email: "not an address", consent: "yes" })
    );
    expect(refused.headers.get("location")).toBe("/status?result=invalid");
    expect(await database.select().from(statusSubscribers)).toHaveLength(2);
    // The address is sealed, and only its keyed hash can find it.
    expect(
      JSON.stringify(await database.select().from(statusSubscribers))
    ).not.toContain("reader@example.com");

    await jobs.notify();
    await jobs.notify();
    expect(
      sent
        .map((mail) => mail.to[0] ?? "")
        .toSorted((one, other) => one.localeCompare(other))
    ).toEqual(["founder@example.com", "reader@example.com"]);
    expect(
      sent.every((mail) => mail.from.address === "status@mail.example")
    ).toBe(true);
    for (const mail of sent) {
      const token = linkIn(mail, "confirm");
      const pressed = await confirm(
        posted(`/status/confirm/${token}/open`, {}),
        { params: Promise.resolve({ token }) }
      );
      expect(pressed.headers.get("location")).toBe("/status?result=confirmed");
      // Good once.
      const again = await confirm(posted(`/status/confirm/${token}/open`, {}), {
        params: Promise.resolve({ token }),
      });
      expect(again.headers.get("location")).toBe("/status?result=gone");
    }
    sent.length = 0;
  });

  it("opens an incident as investigating at five minutes failing, and not before", async () => {
    await aMinute(5, 0);
    // The first failing check, then four more minutes of them: still nothing open.
    for (let failing = 1; failing <= 5; failing += 1) {
      await aMinute(0, 4);
      expect(await incidents()).toEqual([]);
    }
    // Five minutes after the first failing check.
    const tick = await aMinute(0, 4);
    expect(
      tick.checked.find((one) => one.component === "models")
    ).toMatchObject({
      severity: "down",
    });
    const [opened, ...others] = await incidents();
    expect(others).toEqual([]);
    expect(opened).toMatchObject({
      components: ["models"],
      status: "investigating",
      automatic: true,
      impact: "major_outage",
    });
    // The founders' list hears first, with the check's own code; the public list hears in plain words.
    const alert = sent.find((mail) => mail.to[0] === "founder@example.com");
    expect(alert?.subject).toBe(
      "UltraAgent: Thinking and writing has been failing for 5 minutes"
    );
    expect(alert?.text).toContain("failing_calls");
    expect(alert?.text).toContain(opened?.id);
    const notice = sent.find((mail) => mail.to[0] === "reader@example.com");
    expect(notice?.subject).toBe("UltraAgent status: Thinking and writing");
    expect(notice?.text).toContain(
      "Investigating: We're looking into problems with Thinking and writing."
    );
    expect(notice?.text).toContain(
      "Stop these emails: https://example.com/status/leave/"
    );
    expect(notice?.text).not.toContain("failing_calls");
    // A mail client's one-click leave goes to the leave button's own route (RFC 8058).
    expect(notice?.unsubscribeUrl).toMatch(
      /^https:\/\/example\.com\/status\/leave\/[^/]+\/open$/u
    );
    expect(notice?.idempotencyKey).toMatch(/^status-/u);
    sent.length = 0;
    // A second run in the same minute opens nothing more and sends nothing again.
    await jobs.tick();
    expect(await incidents()).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  // Up to 40 minutes of the status job's own work, each minute's calls written and read on real
  // SQL: 1.6 s alone, and past the 5 s default in three of four full parallel runs, so it has the
  // time those minutes take (decision B2Y2).
  it("says monitoring once the calls pass, and closes itself after 30 minutes healthy", async () => {
    let status = "investigating";
    let minutes = 0;
    while (status === "investigating" && minutes < 10) {
      await aMinute(6, 0);
      status = (await incidents())[0]?.status ?? "";
      minutes += 1;
    }
    expect(status).toBe("monitoring");
    expect(sent.map((mail) => mail.text).join("\n")).toContain(
      "Monitoring: Thinking and writing is working again."
    );
    for (let healthy = 1; healthy < 30; healthy += 1) {
      await aMinute(6, 0);
      expect((await incidents())[0]?.status).toBe("monitoring");
    }
    await aMinute(6, 0);
    const [closed] = await incidents();
    expect(closed?.status).toBe("resolved");
    expect(closed?.resolvedAt).not.toBeNull();
    expect(sent.at(-1)?.text).toContain(
      "Resolved: This is resolved. Thinking and writing has worked normally for 30 minutes."
    );
  }, 30_000);

  it("gives the front end a read-only feed with the timeline and no operator in it", async () => {
    const response = await feed();
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const body = z
      .object({
        version: z.literal(1),
        components: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            state: z.string(),
            uptime: z.number().nullable(),
            days: z.array(z.unknown()),
          })
        ),
        incidents: z.array(
          z.object({
            status: z.string(),
            updates: z.array(
              z.object({ status: z.string(), body: z.string() })
            ),
          })
        ),
      })
      .parse(await response.json());
    const models = body.components.find(
      (component) => component.id === "models"
    );
    expect(models?.name).toBe("Thinking and writing");
    expect(models?.days).toHaveLength(90);
    expect(models?.uptime).toBeLessThan(100);
    // Payments are off everywhere in the file, so they are not in service and not listed as down.
    expect(body.components.map((component) => component.id)).not.toContain(
      "payments"
    );
    expect(body.incidents[0]?.updates.map((update) => update.status)).toEqual([
      "resolved",
      "monitoring",
      "investigating",
    ]);
    expect(JSON.stringify(body)).not.toMatch(/system|operator|@/u);
  });

  it("shows that same feed on the public page at /status, and nothing the feed lacks (KI1)", async () => {
    const read = z
      .object({
        components: z.array(z.object({ id: z.string(), name: z.string() })),
      })
      .parse(await (await feed()).json());
    const response = await publicPage(
      new Request("https://example.com/status")
    );
    // The page reads the feed through its own strict schema and says 503 if a field is off, so a
    // 200 here is the real feed holding to that schema, field for field.
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/html; charset=utf-8"
    );
    expect(response.headers.get("content-security-policy")).toContain(
      "script-src 'none'"
    );
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=30, no-transform"
    );
    const html = await response.text();
    for (const component of read.components) {
      expect(html).toContain(`id="c-${component.id}"`);
      expect(html).toContain(component.name);
    }
    const models = /<li class="component" id="c-models">.*?<\/li>/u.exec(
      html
    )?.[0];
    expect(models?.match(/class="bar[ "]/gu)).toHaveLength(90);
    expect(html).toContain("Resolved");
    expect(html).toContain("has worked normally for 30 minutes");
    // Outside its stylesheet (whose font stack says `system-ui`), as the feed holds to.
    expect(html.replace(/<style>.*?<\/style>/u, "")).not.toMatch(
      /system|operator|@/u
    );
    // The form's answer is that visitor's alone, and is never cached.
    const answered = await publicPage(
      new Request("https://example.com/status?result=sent")
    );
    expect(answered.headers.get("cache-control")).toBe(
      "no-store, no-transform"
    );
    expect(await answered.text()).toContain("Check your inbox");
  });

  it("owes a mail again when the email port fails, and sends it once it is back", async () => {
    sent.length = 0;
    mailDown = true;
    for (let failing = 0; failing < 7; failing += 1) await aMinute(0, 4);
    expect(
      (await incidents()).filter((row) => row.status !== "resolved")
    ).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(
      logged.some((line) => line.startsWith("[status] notice not sent"))
    ).toBe(true);
    mailDown = false;
    await jobs.notify();
    expect(
      sent
        .map((mail) => mail.to[0] ?? "")
        .toSorted((one, other) => one.localeCompare(other))
    ).toEqual(["founder@example.com", "reader@example.com"]);
  });

  it("takes someone off with one press of the link in any mail", async () => {
    const mail = sent.find((one) => one.to[0] === "reader@example.com");
    const token = linkIn(mail, "leave");
    const left = await leave(posted(`/status/leave/${token}/open`, {}), {
      params: Promise.resolve({ token }),
    });
    expect(left.headers.get("location")).toBe("/status?result=left");
    const lists = await database
      .select({ list: statusSubscribers.list })
      .from(statusSubscribers);
    expect(lists).toEqual([{ list: "operators" }]);
    // A token that was tampered with takes nobody off.
    const [operator] = await database.select().from(statusSubscribers);
    const forged = `${operator?.id ?? ""}.AAAA`;
    const refused = await leave(posted(`/status/leave/${forged}/open`, {}), {
      params: Promise.resolve({ token: forged }),
    });
    expect(await database.select().from(statusSubscribers)).toHaveLength(1);
    // ...and never says "Done. No more status emails." for it (cold audit 257's sibling).
    expect(refused.headers.get("location")).toBe("/status?result=gone");
  });

  it("checks the sign-up page with our own probe, and lists it only where the probe runs (KI1)", async () => {
    const answers: Response[] = [];
    const probed = createStatusJobs({
      queries: statusQueries(database),
      file: controlPlane,
      world: () => composition.world(),
      mail: () => Promise.resolve(undefined),
      origin: () => "https://example.com",
      secretKey: async () =>
        (await getInstallationSecrets()).secretEncryptionKey,
      now: () => clock,
      log: (line) => logged.push(line),
      probes: {
        signup: signupProbe({
          origin: () => "https://example.com",
          fetch: () =>
            Promise.resolve(
              answers.shift() ?? new Response(null, { status: 503 })
            ),
        }),
      },
    });
    clock += minute;
    answers.push(
      new Response("<!doctype html>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    );
    const healthy = await probed.check();
    expect(healthy.find((each) => each.component === "signup")).toMatchObject({
      severity: "ok",
    });
    // The job without the probe neither checks nor lists the sign-up page.
    expect((await jobs.check()).map((each) => each.component)).not.toContain(
      "signup"
    );
    // A page that stops answering (or answers 503) is down at once on the probe, and an outage at five minutes.
    for (let at = 0; at < 6; at += 1) {
      clock += minute;
      await probed.check();
    }
    const checks = await statusQueries(database).recentChecks(
      "signup",
      clock - 10 * minute
    );
    expect(checks[0]).toMatchObject({ severity: "down", code: "probe_failed" });
    const signup = z
      .object({
        components: z.array(
          z.object({ id: z.string(), name: z.string(), state: z.string() })
        ),
      })
      .parse(await (await feed()).json())
      .components.find((each) => each.id === "signup");
    expect(signup?.name).toBe("Sign-up");
    expect(signup?.state).not.toBe("operational");
    const open = (await incidents()).find(
      (each) => each.components.includes("signup") && each.status !== "resolved"
    );
    expect(open?.status).toBe("investigating");
  });

  it("logs a check that cannot run once, not every round, and again when its cause changes or after it passes", async () => {
    let cause: Error | undefined = new Error(
      "The application origin is unavailable."
    );
    const skipping = createStatusJobs({
      queries: statusQueries(database),
      file: controlPlane,
      world: () => composition.world(),
      mail: () => Promise.resolve(undefined),
      origin: () => "https://example.com",
      secretKey: async () =>
        (await getInstallationSecrets()).secretEncryptionKey,
      now: () => clock,
      log: (line) => logged.push(line),
      probes: {
        signup: () =>
          cause === undefined
            ? Promise.resolve({ ok: true, ms: 5 })
            : Promise.reject(cause),
      },
    });
    const said = () =>
      logged.filter((line) =>
        line.startsWith("[status] could not check signup")
      ).length;
    const before = said();
    for (let round = 0; round < 3; round += 1) {
      clock += minute;
      await skipping.check();
    }
    expect(said() - before).toBe(1);
    cause = new TypeError("Invalid URL");
    clock += minute;
    await skipping.check();
    expect(said() - before).toBe(2);
    cause = undefined;
    clock += minute;
    await skipping.check();
    expect(said() - before).toBe(2);
    cause = new Error("The application origin is unavailable.");
    clock += minute;
    await skipping.check();
    expect(said() - before).toBe(3);
  });
});

// Cold review D4: the form queued mail from our alerts sender to any address, 300 an hour, and a
// caller that sent no Origin and no Sec-Fetch-Site passed as our own page (RAP5).
describe("the public form that asks for status mail", () => {
  const asked = (email: string, headers: Readonly<Record<string, string>>) =>
    subscribe(
      new Request("https://example.com/status/subscribe", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...headers,
        },
        body: new URLSearchParams({ email, consent: "yes" }).toString(),
      })
    );

  it("takes only a post from our own page", async () => {
    const before = await database.select().from(statusSubscribers);
    const refused: readonly Readonly<Record<string, string>>[] = [
      {},
      { "sec-fetch-site": "same-origin" },
      { origin: "https://elsewhere.example" },
      { origin: "https://example.com", "sec-fetch-site": "cross-site" },
      { origin: "https://example.com", "sec-fetch-site": "same-site" },
    ];
    for (const headers of refused) {
      const answer = await asked("stranger@example.org", headers);
      expect(answer.status).toBe(403);
    }
    expect(await database.select().from(statusSubscribers)).toEqual(before);
    // A browser on our own page says our origin, and is taken as before.
    const ours = await asked("reader-two@example.com", {
      origin: "https://example.com",
      "sec-fetch-site": "same-origin",
      "x-forwarded-for": "198.51.100.40",
    });
    expect(ours.headers.get("location")).toBe("/status?result=sent");
  });

  it("asks for at most a few from one place, and a small day's worth from everyone", async () => {
    const fromOnePlace = [];
    for (let at = 0; at < 5; at += 1) {
      const answer = await asked(`one-place-${String(at)}@example.org`, {
        origin: "https://example.com",
        "x-forwarded-for": "198.51.100.99",
      });
      fromOnePlace.push(answer.headers.get("location"));
    }
    expect(fromOnePlace.slice(0, 3)).toEqual(
      Array.from({ length: 3 }, () => "/status?result=sent")
    );
    expect(fromOnePlace.slice(3)).toEqual([
      "/status?result=busy",
      "/status?result=busy",
    ]);
    const results = [];
    for (let at = 0; at < 40; at += 1) {
      const answer = await asked(`many-${String(at)}@example.org`, {
        origin: "https://example.com",
        "x-forwarded-for": `203.0.113.${String(at)}`,
      });
      results.push(answer.headers.get("location"));
    }
    const firstBusy = results.indexOf("/status?result=busy");
    // Thirty a day in all, this file's earlier asks among them: never more, and none after.
    expect(firstBusy).toBeGreaterThan(-1);
    expect(firstBusy).toBeLessThanOrEqual(30 - 3);
    expect(
      results.slice(firstBusy).every((at) => at === "/status?result=busy")
    ).toBe(true);
    const rows = await database.select().from(statusSubscribers);
    expect(
      rows.filter((row) => row.list === "updates").length
    ).toBeLessThanOrEqual(30);
  });
});
