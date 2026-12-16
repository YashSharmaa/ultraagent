/**
 * A dated line ends on the person's own day, at every place that reads one (MEM-LOCAL-DAY;
 * decisions MF9 to MF12). A line "until Friday 20 November" is read at their local 23:59 on the
 * 20th and at their 00:01 on the 21st, in five zones (−8, 0, +5.5, +11 and +13 hours), by every one
 * of the twelve places a memory "today" is read: shown at the first, gone at the second, and a
 * correction stamped with their own day. The purge deletes it only once the 20th has ended
 * everywhere, so never early anywhere. Where nothing says where they are, the day is anywhere on
 * Earth's. And no memory filter or correction may take the UTC day again (the repository check).
 * Real SQL on PGlite with the tree's schema and the real services; made-up people and lines.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { MemoryToolsContext } from "eve/memory";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { instantOf } from "@core/actions/values";
import { memoryToday, purgeDay } from "@core/rights/memory";
import { channelIdentities, memoryDocuments } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  writeMemoryDocument,
  zoneOfUser,
  zoneOfWorkspace,
} from "@db/services/memory-documents";
import {
  correctTheirEntry,
  memoryDayOf,
  memoryOfPerson,
} from "@db/services/memory-page";
import { purgeEndedMemory } from "@db/services/retention";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import { applyTreeSchema } from "../helpers/living-world";
import { seedRegistry } from "@tests/helpers/prompts";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
}
const state = vi.hoisted((): Hoisted => ({}));

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    stackFor: () => ({
      // The Mini App's edit reads a line's own health question where nobody waits (TQ3): these
      // lines are about seats, so the vendor says no. Anything else asked still finds no model.
      llm: {
        decide: (request: { readonly promptCacheKey?: string }) =>
          request.promptCacheKey === "health-note-v1"
            ? Promise.resolve({
                answers: [
                  { id: "health_fact", value: false, probability: 0.01 },
                ],
                usage: {
                  inputTokens: 0,
                  cachedInputTokens: 0,
                  outputTokens: 0,
                },
                asked: "one_judgment",
              })
            : Promise.reject(new TypeError("No model here.")),
      },
    }),
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
    ledger: {
      record: () => Promise.resolve(),
      require: () => Promise.resolve(),
    },
  },
}));

const { memoryBackendFor } = await import("@agent/lib/memory-backend");
const { whatWeRememberText, whatWeHoldText, personFromIdentity } =
  await import("@agent/lib/rights/desk");
const { memoryView } = await import("@agent/lib/app/views");
const { changeMemory } = await import("@agent/lib/app/actions");
const { memorySnapshot } = await import("@agent/lib/memory/snapshot");
const { momentsOf } = await import("@agent/lib/memory/moments");
const { ownedFileMemory, preserveProfileMemoryCancellation } =
  await import("@agent/lib/profile-memory");
const { default: plane } = await import("@config/control-plane");

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
}, 120_000);
afterEach(() => {
  vi.useRealTimers();
});
afterAll(async () => {
  await client.close();
});

/** The five offsets the review tests, each a real zone on 20 November 2026. */
const zones = [
  { zone: "America/Los_Angeles", offset: -8 },
  { zone: "Europe/London", offset: 0 },
  { zone: "Asia/Kolkata", offset: 5.5 },
  { zone: "Australia/Sydney", offset: 11 },
  { zone: "Pacific/Auckland", offset: 13 },
] as const;
const lastDay = { year: 2026, month: 11, day: 20 } as const;
const nextDay = { year: 2026, month: 11, day: 21 } as const;
const ended = "Staying at the Taj in Goa";
const momentWords = "job interview at Northwind";

interface Person {
  readonly userId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly key: string;
  readonly chat: number;
}

let chats = 82_000;

async function personIn(zone: string | undefined): Promise<Person> {
  chats += 1;
  const chat = chats;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: String(chat),
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `day-${String(chat)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set(
      zone === undefined
        ? { timezone: null, phoneE164: null, country: null }
        : { timezone: zone, timezoneSource: "stated" }
    )
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: String(chat),
    userId: identity.userId,
    market: "dev",
  });
  const scope = accessScopeForUser(`better-auth:${identity.userId}`);
  const { ensureScope } = await import("@db/services/scope");
  await ensureScope(scope);
  const key = `day-key-${String(chat)}`;
  await writeMemoryDocument(database, {
    key,
    workspaceId: scope.workspaceId,
    expectedVersion: null,
    content: [
      "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->",
      `0: ${ended} [until 2026-11-20]`,
      "1: Prefers window seats",
      `2: [moment 2026-11-19 interview] ${momentWords} [until 2026-11-20]`,
      "",
    ].join("\n"),
  });
  return {
    userId: identity.userId,
    conversationId,
    workspaceId: scope.workspaceId,
    key,
    chat,
  };
}

function appPerson(person: Person) {
  return {
    sessionId: "app-session",
    userId: person.userId,
    channel: "simulator" as const,
    externalId: String(person.chat),
    subjectHash: "d".repeat(32),
    market: "dev",
    opening: undefined,
    expiresAt: Date.now() + 3_600_000,
  };
}

function rightsPerson(person: Person) {
  return personFromIdentity({
    userId: person.userId,
    channel: "simulator",
    senderId: String(person.chat),
    market: "dev",
    conversation: {
      channel: "simulator",
      conversationId: String(person.chat),
    },
  });
}

/** The chat's own correct_memory, as a turn gets it, over the person's real document. */
async function chatCorrection(person: Person) {
  const principal = messagingAuth({
    userId: person.userId,
    channel: "simulator",
    conversationId: person.conversationId,
    conversation: {
      channel: "simulator",
      conversationId: String(person.chat),
    },
    market: "dev",
    route: "tools",
    turnKey: `day-turn-${String(person.chat)}`,
    inboundId: 1n,
    subjectHash: "d".repeat(32),
  });
  const context: MemoryToolsContext = {
    abortSignal: new AbortController().signal,
    channel: { kind: "channel:eve", metadata: {} },
    memory: {
      scope: {
        key: person.key,
        namespace: "profile-memory-v1",
        value: person.workspaceId,
      },
      slot: "profile",
    },
    session: { auth: { current: principal, initiator: null }, id: "s" },
  };
  const tools =
    await preserveProfileMemoryCancellation(ownedFileMemory()).tools(context);
  const correct = tools?.correct_memory;
  if (!correct) throw new Error("No correct_memory on a chat turn.");
  return (text: string) =>
    correct.execute(
      { index: 1, text },
      toolContextFor({ auth: { current: principal, initiator: null } })
    );
}

async function documentOf(person: Person) {
  const [row] = await database
    .select({ content: memoryDocuments.content })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.key, person.key));
  return row?.content ?? "";
}

/** What each of the twelve places reads at this instant: shown, and the day a correction is stamped. */
async function sitesAt(person: Person, at: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
  const scope = accessScopeForUser(`better-auth:${person.userId}`);
  const today = await memoryDayOf(database, scope, at);
  const read = await memoryBackendFor(person.workspaceId).read({
    key: person.key,
    signal: new AbortController().signal,
  });
  const viewed = await memoryView(appPerson(person));
  const page = await memoryOfPerson(database, scope, today);
  const snapshot = JSON.stringify(
    await memorySnapshot({
      plane,
      userId: person.userId,
      market: "dev",
      now: at,
    })
  );
  const remember = await whatWeRememberText(rightsPerson(person));
  const hold = await whatWeHoldText(rightsPerson(person));
  const moments = await momentsOf(person.userId);
  const shown = {
    // 1. What a turn's recall reads, through the memory backend.
    read: read?.content.includes(ended) === true,
    // 2-4 and 8-9: the page, the export, the app's view and their corrections read this day.
    page: page.some((entry) => entry.text === ended),
    // 5. The app's memory view.
    app: viewed.items.some((item) => item.text === ended),
    // 6. Their memory page's hosted copy.
    snapshot: snapshot.includes(ended),
    // 10 and 11. The two rights answers in chat.
    remember: remember.includes("Taj"),
    hold: hold.includes("Taj"),
    // 12. Their moments, for the follow-ups.
    moments: moments.some((moment) => moment.words === momentWords),
  };
  vi.useRealTimers();
  return { today, shown };
}

const allShown = {
  read: true,
  page: true,
  app: true,
  snapshot: true,
  remember: true,
  hold: true,
  moments: true,
};
const noneShown = Object.fromEntries(
  Object.keys(allShown).map((site) => [site, false])
);

describe("a dated line ends on their own day, at all twelve places (MEM-LOCAL-DAY)", () => {
  for (const { zone, offset } of zones) {
    it(`at ${String(offset)} hours (${zone}): shown to 23:59 on the 20th, gone at 00:01 on the 21st, corrections on their day`, async () => {
      const person = await personIn(zone);
      expect(await zoneOfUser(database, person.userId, Date.now())).toBe(zone);
      expect(
        await zoneOfWorkspace(database, person.workspaceId, Date.now())
      ).toBe(zone);
      const lastMinute = instantOf(lastDay, 23 * 60 + 59, zone);
      const firstMinute = instantOf(nextDay, 1, zone);
      const before = await sitesAt(person, lastMinute);
      expect(before.today).toBe("2026-11-20");
      expect(before.shown).toEqual(allShown);
      const after = await sitesAt(person, firstMinute);
      expect(after.today).toBe("2026-11-21");
      expect(after.shown).toEqual(noneShown);
      // Corrections, in chat (site 2), in the app (site 3) and on the page (site 4, the same
      // `correctTheirEntry` with `memoryDayOf`): the old words stop holding on their own day.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(lastMinute);
      await (
        await chatCorrection(person)
      )("Prefers aisle seats");
      vi.setSystemTime(firstMinute);
      await changeMemory(appPerson(person), {
        intent: "save",
        document: person.key,
        index: 1,
        text: "Prefers aisle seats, front rows",
      });
      vi.useRealTimers();
      const scope = accessScopeForUser(`better-auth:${person.userId}`);
      expect(
        await correctTheirEntry(database, scope, {
          documentKey: person.key,
          index: 1,
          text: "Prefers any seat",
          today: await memoryDayOf(database, scope, firstMinute),
        })
      ).toBe("saved");
      const stamps = [
        ...(await documentOf(person)).matchAll(/\[was (\d{4}-\d{2}-\d{2})/gu),
      ].map(([, day]) => day);
      expect(stamps).toEqual(["2026-11-20", "2026-11-21", "2026-11-21"]);
    }, 60_000);
  }

  it("reads anywhere on Earth's day where nothing says where they are, so a line is never hidden early", async () => {
    const person = await personIn(undefined);
    expect(await zoneOfUser(database, person.userId, Date.now())).toBe(
      undefined
    );
    // 08:00 UTC on the 21st is the 21st nearly everywhere, and still the 20th twelve hours west.
    const morning = Date.UTC(2026, 10, 21, 8, 0);
    const shown = await sitesAt(person, morning);
    expect(shown.today).toBe("2026-11-20");
    expect(shown.shown).toEqual(allShown);
    const later = await sitesAt(person, Date.UTC(2026, 10, 21, 12, 1));
    expect(later.today).toBe("2026-11-21");
    expect(later.shown).toEqual(noneShown);
  });
});

describe("the purge deletes a dated line only once its day has ended everywhere", () => {
  it("never early in any of the five zones, and gone half a day after it ends at UTC−12", async () => {
    for (const { zone } of zones) {
      // Their last minute of the 20th, and their first of the 21st.
      for (const at of [
        instantOf(lastDay, 23 * 60 + 59, zone),
        instantOf(nextDay, 1, zone),
      ]) {
        expect(purgeDay(at) <= "2026-11-20", `${zone} ${String(at)}`).toBe(
          true
        );
        // Their own today never runs ahead of the purge's: what they still see is never deleted.
        expect(purgeDay(at) <= memoryToday(at, zone)).toBe(true);
      }
    }
    const person = await personIn("America/Los_Angeles");
    // The last place on Earth reaches the 21st at 12:00 UTC on the 21st.
    const stillThe20th = Date.UTC(2026, 10, 21, 11, 59);
    expect(
      (
        await purgeEndedMemory(database, {
          today: purgeDay(stillThe20th),
          heldUsers: [],
        })
      ).removed
    ).toBe(0);
    expect(await documentOf(person)).toContain(ended);
    const ended21st = Date.UTC(2026, 10, 21, 12, 1);
    await purgeEndedMemory(database, {
      today: purgeDay(ended21st),
      heldUsers: [],
    });
    expect(await documentOf(person)).not.toContain(ended);
  });
});

// The repository check ----------------------------------------------------------------------

const roots = ["agent", "app", "compose", "core", "db"];

function productionFiles() {
  const files: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "tests" || name.startsWith(".")) {
        continue;
      }
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.tsx?$/u.test(name) || /\.test\.tsx?$/u.test(name)) continue;
      files.push({
        path: relative(process.cwd(), path),
        text: readFileSync(path, "utf8"),
      });
    }
  };
  for (const root of roots) walk(join(process.cwd(), root));
  return files;
}

/** What makes a file a memory filter or correction: it reads a dated line against a day. */
const memoryDayReaders =
  /\b(?:withoutEnded|momentsRunOut|memoryOfPerson|correctEntry|correctTheirEntry|purgeEndedMemory)\(|\.until\s*(?:>=|<)\s*today\b/u;

describe("the repository check (MEM-LOCAL-DAY)", () => {
  it("finds no memory filter or correction that takes the UTC day", () => {
    const readers = productionFiles().filter(({ text }) =>
      memoryDayReaders.test(text)
    );
    // The twelve places, and the services under them, are all found by this.
    expect(readers.length).toBeGreaterThanOrEqual(12);
    const utcDay = /toISOString\(\)\.slice\(0,\s*10\)/u;
    expect(
      readers.filter(({ text }) => utcDay.test(text)).map(({ path }) => path)
    ).toEqual([]);
  });
});
