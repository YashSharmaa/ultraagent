/**
 * Watches on an Outlook the app-connection service holds, through the real sweep (OLK28, OLK29):
 * real SQL (PGlite with the tree's migrations), the real composition's gates for that person at
 * `internal`, the relay adapters and the service's own adapter on a fake service in its own wire
 * format, with a fake Graph behind its proxy route. The cold check of 2026-11-27 found two things:
 *
 * - a watch parked while the service said the account needed connecting again was never woken
 *   when they connected it again through the service, so a reply that landed was never told
 *   (only a grant of ours coming back woke parked watches);
 * - a watch's looks took the deployment's whole background share of relayed calls by about day
 *   12 at its hourly default, and then every look was refused, counted toward stopping, and the
 *   watch ended with "Reconnect Google" for someone on Outlook whose connection still worked.
 *
 * Where it meets `release/v0.33.19` (SXR24): round 7's one mail read, which only a Gmail mailbox
 * is pushed for, never wakes or feeds such a watch; and an errand's mail sent from such an Outlook
 * makes no errand watch, so the escalation book has no look to rest a step on.
 *
 * The one path that starts a conversation stands in at its boundary and keeps what it was asked
 * to say; the content screen and decision 25's question each need a model, so they stand in at
 * their own modules, and a send's 20 s to take it back pass with no [Undo]. Made-up people and
 * keys only; nobody's mail is read.
 */
import { randomUUID } from "node:crypto";
import type { ToolContext } from "eve/tools";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { appCatalogue } from "@config/settings";
import type { MailBatch } from "@core/monitors/batch";
import type { MonitorTarget } from "@core/monitors/model";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import type { ReachRequest } from "@agent/lib/messaging/proactive";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { readEverySignoff } from "@tests/helpers/compliance";
import { FakeComposio, fakeComposioHost } from "@tests/helpers/fake-composio";
import { graphCalendar, graphMail } from "@tests/helpers/outlook-calls";
import type { SeenRequest } from "@tests/helpers/outlook-calls";
import { applyTreeSchema, seedPerson } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

// The repository ships the app catalogue empty: this runs on a made-up one, read from the fake
// service's made-up toolkits by the snapshot's own code.
vi.mock("@adapters/apps/composio/catalogue/index.json", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpIndexModule()
);
vi.mock("@adapters/apps/composio/catalogue/files", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpFilesModule()
);

// A whole composition and a database per file: well past the 5 s default on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const pglite = new PGlite();
const testDb = drizzle(pglite);

/** The content screen a look hands its read to, which this stand-in never reads. */
interface ScreenStandIn {
  readonly screen?: undefined;
}

interface Wiring {
  composition?: Composition;
  /** Every line the sweep asked to send, as the one way out was handed it. */
  readonly said: ReachRequest[];
  /** Every host asked that is not the connection service's, Google's included. */
  readonly outside: string[];
}
const state = vi.hoisted((): Wiring => ({ said: [], outside: [] }));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return testDb;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));
// The content screen reads each item with a model, as decision 25's question does: stood in for.
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (_ctx: Pick<ToolContext, "session">, read: string) =>
    Promise.resolve(z.json().parse(JSON.parse(read))),
}));
vi.mock("@agent/lib/google-workspace/work-inbox", () => ({
  checkWorkInbox: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/screen", () => ({
  readThroughScreen: (
    _screen: ScreenStandIn,
    input: { readonly text: string }
  ) =>
    Promise.resolve({
      read: { text: input.text, status: "clean", note: undefined },
      outcome: undefined,
    }),
}));
// Nobody is in a meeting here: that is the sweep's own test's.
vi.mock("@agent/lib/proactive/busy", async (original) => ({
  ...(await original<object>()),
  inMeetingNow: () => Promise.resolve(undefined),
}));
// A send's 20 s to take it back pass with no [Undo] (BD3).
vi.mock("@agent/lib/messaging/undo", async (original) => ({
  ...(await original<object>()),
  withUndo: async <T>(input: { readonly send: () => Promise<T> }) => ({
    sent: true as const,
    result: await input.send(),
  }),
}));
// The one path that starts a conversation, at its boundary: what it was asked to say is kept.
vi.mock("@agent/lib/messaging/proactive", async (original) => ({
  ...(await original<object>()),
  mayWorkFor: () => Promise.resolve({ action: "send" }),
  reachPerson: (request: ReachRequest) => {
    state.said.push(request);
    return Promise.resolve({ outcome: "sent" });
  },
}));

const { checkMonitorNow } = await import("@agent/lib/monitors/sweep");
const { repliedMeanwhile } = await import("@agent/lib/monitors/chase");
const { activeReplyWatches, createMonitor, listMonitors, monitorById } =
  await import("@db/services/monitors");
const { answerLinkCode } = await import("@agent/lib/messaging/link-codes");
const { holdForConfirmation } = await import("@db/services/confirmations");
const { activateAppAccount, holdAppAccount, markAppsDeleting, removeAppRow } =
  await import("@db/services/app-connections");
const { appOwnerRefOf } = await import("@agent/lib/apps/connection/owner");
const { createMonitorTool } = await import("@agent/tools/monitors");
const { outlookSend } = await import("@agent/tools/outlook");
const { gmailSend } = await import("@agent/tools/gmail");

// Keys built at run time, never literals.
const key = ["cmp", "test", "x".repeat(16)].join("_");
const chats = [4501, 4502, 4503, 4504, 4505, 4506] as const;

const isCalendar = (url: string) =>
  /\/(?:calendarView|events|calendar|calendars)(?:\/|$|\?)/u.test(
    new URL(url).pathname
  );

async function seen(request: Request): Promise<SeenRequest> {
  const text = await request.text();
  return {
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: text === "" ? undefined : text,
  };
}

const answerFor = (request: SeenRequest) =>
  isCalendar(request.url) ? graphCalendar(request) : graphMail(request);

const fake = new FakeComposio({ main: key });
let signInId = "";

/** A person whose Outlook the service holds, connected and theirs. */
async function personWithHeldOutlook(chat: number) {
  const person = await seedPerson(testDb, { chat, disclosedAt: new Date() });
  const owner = appOwnerRefOf(person.userId);
  const subject = subjectHash("telegram", String(chat));
  const account = fake.addAccount({
    user_id: owner,
    app: "outlook",
    authConfig: signInId,
  });
  const row = await holdAppAccount({
    userId: person.userId,
    ownerRef: owner,
    subjectHash: subject,
    market: "us",
    app: "outlook",
    connectKind: "oauth-managed",
    accountId: account.id,
    holdUntil: new Date(Date.now() + 600_000),
  });
  await activateAppAccount({ id: row, userId: person.userId, now: new Date() });
  return { ...person, owner, subject, row, account: account.id, chat };
}

type Person = Awaited<ReturnType<typeof personWithHeldOutlook>>;

/** A reply watch on their Outlook for Ana, looking from before her mail landed. */
async function aReplyWatch(person: Person, everyMinutes: number) {
  const id = randomUUID();
  const now = Date.now();
  const target: MonitorTarget = {
    kind: "reply",
    from: "ana@example.com",
    mailbox: "microsoft",
  };
  const made = await createMonitor(testDb, {
    id,
    scope: accessScopeForUser(`better-auth:${person.userId}`),
    market: "us",
    conversationChannel: "telegram",
    conversationId: person.conversationId,
    label: "Ana's reply",
    target,
    // Her mail of 8 November has not been seen yet.
    state: {
      reply: { since: Date.parse("2026-11-01T00:00:00Z"), seen: [] },
    },
    host: undefined,
    everyMinutes,
    fasterAgreed: false,
    afterHit: "stop",
    offer: "none",
    nextCheckAt: now,
    expiresAt: now + 30 * 86_400_000,
    now,
  });
  if (made.outcome !== "created") throw new Error("No watch was made.");
  return id;
}

/** What the counters hold for one door this month, across every source. */
async function counted(door: string) {
  const { rows } = await pglite.query(
    `SELECT coalesce(sum(used), 0)::int n FROM request_windows WHERE door = $1`,
    [door]
  );
  return z.array(z.object({ n: z.number() })).parse(rows)[0]?.n ?? 0;
}

/** The deployment's background share of relayed calls this month, used up by other work. */
async function backgroundShareUsedUp() {
  const at = new Date();
  const month = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  await pglite.query(
    `INSERT INTO request_windows (door, source, window_start, used) VALUES ('apps.relay.scheduled', 'deployment', $1, $2)
     ON CONFLICT (door, source, window_start) DO UPDATE SET used = excluded.used`,
    [month.toISOString(), appCatalogue.relay.scheduledCallsPerMonth]
  );
}

async function backgroundShareBack() {
  await pglite.query(
    `DELETE FROM request_windows WHERE door = 'apps.relay.scheduled'`
  );
}

const mailReadsSince = (from: number) =>
  fake.proxied
    .slice(from)
    .filter(
      (request) =>
        request.method === "GET" &&
        new URL(request.url).pathname === "/v1.0/me/messages"
    ).length;

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  signInId = fake.addAuthConfig({
    toolkit: { slug: "outlook" },
    auth_scheme: "OAUTH2",
    is_composio_managed: true,
  }).id;
  fake.proxyTarget = async (request) => answerFor(await seen(request));
  // Our own Microsoft app is not registered here, as on a hosted server: no Microsoft keys.
  const env = new Map<string, string>([
    ["COMPOSIO_API_KEY", key],
    ["GOOGLE_OAUTH_CLIENT_ID", "made-up-google-client"],
    ["GOOGLE_OAUTH_CLIENT_SECRET", "made-up-google-secret"],
    [
      "INTERNAL_SUBJECTS",
      chats.map((chat) => `telegram:${String(chat)}`).join(","),
    ],
  ]);
  state.composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.now(),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const { host } = new URL(request.url);
      if (host === fakeComposioHost) return fake.handle(request);
      state.outside.push(host);
      return new Response(JSON.stringify({ error: { code: 503 } }), {
        status: 503,
      });
    },
    readEnv: (name) => env.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([{ path: "markets.us.status", value: "internal" }]),
  });
});

afterAll(async () => {
  await pglite.close();
});

describe("a watch parked on an Outlook the service holds, connected again through it (OLK28)", () => {
  it("looks at once from where it left off, and tells the answer that landed meanwhile", async () => {
    const kim = await personWithHeldOutlook(chats[0]);
    // The service now says the account needs connecting again.
    const held = fake.accounts.get(kim.account);
    if (!held) throw new Error("No account at the service.");
    held.status = "EXPIRED";
    const id = await aReplyWatch(kim, appCatalogue.relay.watchEveryMinutes);
    expect(await checkMonitorNow(id)).toBe("deferred");
    const parked = await monitorById(testDb, id);
    expect(parked?.status).toBe("paused");
    expect(parked?.state.parked).toMatchObject({ provider: "microsoft" });
    expect(state.said).toEqual([]);
    // Connected again through the service: the account it replaces goes, a new one is held, and
    // their code from the chat makes it theirs.
    const going = await markAppsDeleting({
      userId: kim.userId,
      app: "outlook",
      now: new Date(),
    });
    await Promise.all(going.map((one) => removeAppRow(one.id)));
    const again = fake.addAccount({
      user_id: kim.owner,
      app: "outlook",
      authConfig: signInId,
    });
    const row = await holdAppAccount({
      userId: kim.userId,
      ownerRef: kim.owner,
      subjectHash: kim.subject,
      market: "us",
      app: "outlook",
      connectKind: "oauth-managed",
      accountId: again.id,
      holdUntil: new Date(Date.now() + 600_000),
    });
    const code = await holdForConfirmation(testDb, {
      id: row,
      userId: kim.userId,
      kind: "app",
      provider: "outlook",
      market: "us",
      subjectHash: kim.subject,
      now: Date.now(),
    });
    const before = fake.proxied.length;
    const answered = await answerLinkCode({
      userId: kim.userId,
      ownWords: `LINK ${code.code}`,
      now: new Date(),
    });
    expect(answered?.said).toContain("Outlook");
    await vi.waitFor(
      () => {
        expect(state.said.map((line) => line.text).join("\n")).toContain("Ana");
      },
      { timeout: 10_000, interval: 25 }
    );
    expect(mailReadsSince(before)).toBeGreaterThan(0);
    const woken = await monitorById(testDb, id);
    expect(woken?.state.parked).toBeUndefined();
  });
});

describe("a watch on an Outlook the service holds, within the relay's month (OLK29)", () => {
  it("puts a look the month refused off to its next time, counts nothing toward stopping, and never says Google", async () => {
    state.said.length = 0;
    const lou = await personWithHeldOutlook(chats[1]);
    const id = await aReplyWatch(lou, appCatalogue.relay.watchEveryMinutes);
    await backgroundShareUsedUp();
    try {
      const before = Date.now();
      // More looks in a row than it takes to stop a watch that cannot read.
      for (let look = 0; look < 8; look += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One look after another, as the sweep runs them.
        expect(await checkMonitorNow(id)).toBe("deferred");
      }
      const watch = await monitorById(testDb, id);
      expect(watch?.status).toBe("active");
      expect(watch?.failures).toBe(0);
      expect(watch?.state.parked).toBeUndefined();
      // Its next look is at its own time, never sooner.
      expect(watch?.nextCheckAt.getTime()).toBeGreaterThan(
        before + (appCatalogue.relay.watchEveryMinutes / 2) * 60_000
      );
      expect(state.said).toEqual([]);
    } finally {
      await backgroundShareBack();
    }
  });

  it("takes each look from the watches' own share as well, and a person's own press from theirs", async () => {
    state.said.length = 0;
    const max = await personWithHeldOutlook(chats[2]);
    const id = await aReplyWatch(max, appCatalogue.relay.watchEveryMinutes);
    const watches = await counted("apps.relay.watches");
    const scheduled = await counted("apps.relay.scheduled");
    await checkMonitorNow(id);
    expect(await counted("apps.relay.watches")).toBe(watches + 1);
    expect(await counted("apps.relay.scheduled")).toBe(scheduled + 1);
    // A chaser's [Send] looks once more for a reply first: their own read, never a watch's, so it
    // goes through when the background share is gone.
    const watch = await monitorById(testDb, id);
    if (watch?.target.kind !== "reply") throw new Error("No watch.");
    await backgroundShareUsedUp();
    try {
      const before = fake.proxied.length;
      const calls = await counted("apps.relay.calls");
      await repliedMeanwhile({
        monitor: watch,
        target: {
          ...watch.target,
          chase: { at: Date.now(), to: "ana@example.com" },
        },
        subject: max.subject,
        now: Date.now(),
      });
      expect(mailReadsSince(before)).toBe(1);
      expect(await counted("apps.relay.calls")).toBe(calls + 1);
      expect(await counted("apps.relay.watches")).toBe(watches + 1);
    } finally {
      await backgroundShareBack();
    }
  });

  it("is set to look every few hours, as the relay's month allows, and says so; a faster one is never asked for", async () => {
    const ned = await personWithHeldOutlook(chats[3]);
    const ctx = toolContextFor({
      auth: {
        current: messagingAuth({
          userId: ned.userId,
          channel: "telegram",
          conversationId: ned.conversationId,
          conversation: {
            channel: "telegram",
            conversationId: String(ned.chat),
          },
          market: "us",
          route: "tools",
          turnKey: "turn-watch-1",
          inboundId: 1n,
          subjectHash: ned.subject,
        }),
        initiator: null,
      },
    });
    const set = z
      .object({ set: z.literal(true), id: z.string(), every: z.string() })
      .parse(
        await createMonitorTool.execute(
          { kind: "reply", label: "Ana's reply", from: "ana@example.com" },
          ctx
        )
      );
    expect(set.every).toBe(
      `every ${String(appCatalogue.relay.watchEveryMinutes / 60)} hours`
    );
    expect((await monitorById(testDb, set.id))?.everyMinutes).toBe(
      appCatalogue.relay.watchEveryMinutes
    );
    const approval = createMonitorTool.approval;
    if (!approval || !("request" in approval)) {
      throw new Error("The watch tool has no approval.");
    }
    const refused = z
      .object({ type: z.literal("denied"), reason: z.string() })
      .parse(
        await approval.request({
          ...ctx,
          toolName: "monitors-create",
          toolInput: {
            kind: "reply",
            label: "Ana's reply",
            from: "ana@example.com",
            everyMinutes: 15,
            days: 30,
          },
        })
      );
    expect(refused.reason).toContain(
      `every ${String(appCatalogue.relay.watchEveryMinutes / 60)} hours at most`
    );
  });
});

/** A turn of theirs in their own chat, at `internal`. */
function turnContextOf(person: Person, turnKey: string) {
  return toolContextFor({
    auth: {
      current: messagingAuth({
        userId: person.userId,
        channel: "telegram",
        conversationId: person.conversationId,
        conversation: {
          channel: "telegram",
          conversationId: String(person.chat),
        },
        market: "us",
        route: "tools",
        turnKey,
        inboundId: 1n,
        subjectHash: person.subject,
      }),
      initiator: null,
    },
  });
}

describe("round 7's one mail read beside a watch on an Outlook the service holds (SXR24)", () => {
  // Only a Gmail mailbox is pushed (R7-2, R7-5): its push look wakes that mailbox's own watches and
  // hands them its one read. A watch on Outlook is never one of them, and one looked at with a Gmail
  // push's batch in hand still reads Outlook through the relay, as a watch's own look (OLK29), and
  // takes nothing of the batch, its counter included.
  it("is never woken by a Gmail push, and handed a push's batch still reads Outlook through the relay as a watch's look", async () => {
    state.said.length = 0;
    const ora = await personWithHeldOutlook(chats[4]);
    const id = await aReplyWatch(ora, appCatalogue.relay.watchEveryMinutes);
    expect(
      await activeReplyWatches(testDb, { userId: ora.userId, limit: 50 })
    ).toEqual([]);
    // A Gmail push look's one history read, holding a mail from Ana that would be a hit if taken.
    const batch: MailBatch = {
      mail: [
        {
          id: "gmail-batch-1",
          threadId: "gmail-thread-1",
          from: "Ana <ana@example.com>",
          subject: "Only in the Gmail batch",
          date: "Sun, 08 Nov 2026 09:00:00 +0000",
          snippet: "Only in the Gmail batch",
          addedIn: "901",
        },
      ],
      from: "900",
      through: "901",
    };
    const before = fake.proxied.length;
    const watches = await counted("apps.relay.watches");
    const scheduled = await counted("apps.relay.scheduled");
    await checkMonitorNow(id, Date.now(), "push", batch);
    // One relayed read of their Outlook, from the watches' own paced share and the background one.
    expect(mailReadsSince(before)).toBe(1);
    expect(await counted("apps.relay.watches")).toBe(watches + 1);
    expect(await counted("apps.relay.scheduled")).toBe(scheduled + 1);
    // Ana's reply in Outlook is what it told, and nothing of the batch: no counter of Gmail's either.
    expect(state.said).toHaveLength(1);
    expect(JSON.stringify(state.said)).not.toContain("Only in the Gmail batch");
    expect((await monitorById(testDb, id))?.state.reply?.historyId).toBe(
      undefined
    );
  });
});

describe("an errand's mail sent from an Outlook the service holds (the escalation book, SXR24)", () => {
  // An errand's watch, its looks and its escalation read Gmail alone (OLK26, EX6): only Gmail's
  // send carries an errand watch. On a held Outlook that send is pointed at Outlook before anything
  // goes, and Outlook's send goes through the relay and makes no watch, so there is never a look
  // for the escalation book to rest a step on, and nothing is read or sent from Gmail for it.
  it("makes no errand watch either way, so no step can be offered on silence nobody read", async () => {
    const pia = await personWithHeldOutlook(chats[5]);
    const mail = {
      to: ["nodal.officer@goindigo.example"],
      cc: [],
      bcc: [],
      subject: "Refund for PNR QX7ZT2",
      body: "When will my refund for PNR QX7ZT2 be processed?",
    };
    const outside = state.outside.length;
    await expect(
      gmailSend.execute(mail, turnContextOf(pia, "turn-errand-1"))
    ).rejects.toThrow('Make the same call again on that one ("microsoft")');
    const before = fake.proxied.length;
    expect(
      await outlookSend.execute(mail, turnContextOf(pia, "turn-errand-2"))
    ).toMatchObject({ sent: true });
    expect(
      fake.proxied
        .slice(before)
        .some(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname.startsWith("/v1.0/me/")
        )
    ).toBe(true);
    expect(
      await listMonitors(
        testDb,
        accessScopeForUser(`better-auth:${pia.userId}`)
      )
    ).toEqual([]);
    expect(state.outside.slice(outside)).toEqual([]);
  });
});
