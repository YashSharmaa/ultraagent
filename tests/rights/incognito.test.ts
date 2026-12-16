/**
 * Incognito (TS-08, decision RR13) and the voice-note choices (VO-07, RR14), on a real SQL engine
 * with the real rights services, the real kept-files path and a store that holds bytes in memory.
 * A 10-turn incognito session keeps 0 memory lines, 0 health facts, 0 filed items and 0 files or
 * recordings; when it ends, its messages, turns, delivery records, what was made, set up or started
 * in it all go, while what came before it and the counts with no words stay. With the voice choice
 * set, a voice note is heard and 0 audio is kept, in the store or the database.
 */
import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import controlPlane from "@config/control-plane";
import { originalFormatOf } from "@core/media/originals";
import { privacyRequestIn } from "@core/rights/requests";
import type { ScheduleToFn } from "eve/schedules";
import { z } from "zod";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localFsDefinition } from "@adapters/blob/local-fs/definition";
import type { BlobPort } from "@core/ports/blob";
import type { takeRequestSlot } from "@db/services/request-windows";
import type { RightsPerson } from "@agent/lib/rights/desk";
import type { Ctl } from "@core/ports/common";
import { applyTreeSchema } from "../helpers/living-world";
import { aPersonWhoUsedEverything, countRows, tablesHolding } from "./fixtures";

const client = new PGlite();
const database = drizzle(client);

/** The bucket: the real local-fs blob adapter, in a folder of this run's own. */
let store: BlobPort;
let root: string;

const told: string[] = [];
const cancelled: string[] = [];
const slotsTaken: string[] = [];
vi.mock("@compose/production", () => ({
  ledgerKeyring: () => undefined,
  productionComposition: {
    stackFor: () => ({
      blob: store,
      // The store a deletion reads, as erasure and a forget's files reach it (SF6).
      blobForDeletion: store,
      authorize: () => Promise.resolve({ outcome: "allow" }),
    }),
  },
}));
vi.mock("@agent/lib/rights/desk", () => ({
  tellPerson: (_person: RightsPerson, _key: string, text: string) => {
    told.push(text);
    return Promise.resolve({ landed: true });
  },
}));
vi.mock("@agent/lib/orchestration/start", () => ({
  cancelTasks: (_to: ScheduleToFn | undefined, ids: readonly string[]) => {
    cancelled.push(...ids);
    return Promise.resolve([]);
  },
}));
const failures: string[] = [];
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: (what: string, cause: unknown) => {
    failures.push(`${what}: ${String(cause)}`);
  },
}));
// The inbox look stops at its first door once incognito says no; this records whether it got there.
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: (
    _database: Parameters<typeof takeRequestSlot>[0],
    input: { readonly source: string }
  ) => {
    slotsTaken.push(input.source);
    return Promise.resolve(false);
  },
}));

const {
  startIncognito,
  endIncognito,
  endLapsedIncognito,
  sayLapsedIncognito,
  deleteReleasedIncognito,
} = await import("@agent/lib/rights/incognito");
const { incognitoHere, incognitoAnywhere, whatTheyKeep } =
  await import("@agent/lib/rights/keeping");
const { answerVoiceAsk } = await import("@agent/lib/rights/voice");
const {
  keepTheirOriginals,
  listOriginals,
  originalsPrefixOf,
  partKey,
  sealUpload,
  uploadFolder,
} = await import("@agent/lib/media/originals");
const { fileFromInbox } = await import("@agent/lib/monitors/inbox");
const { incognitoOn, messagingAuth, turnAttributes } =
  await import("@agent/lib/messaging/attributes");
const { incognitoEndedSinceTurn } = await import("@agent/lib/rights/keeping");
const { workspacePrefixesOf } = await import("@agent/lib/compute/snapshot");
const { heldIncognito } = await import("@db/services/incognito");
const workstreams = (await import("@agent/memory/workstreams")).default;

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
const copy = controlPlane.copy.rights;

async function run(query: string, values: readonly unknown[] = []) {
  await client.query(query, [...values]);
}

async function personNamed(externalId: string) {
  const person = await aPersonWhoUsedEverything(
    { client, database },
    { externalId, word: `${externalId}before` }
  );
  const rights = {
    userId: person.userId,
    workspaceId: person.workspaceId,
    subject: person.subject,
    channel: "simulator" as const,
    market: "us",
    conversation: {
      channel: "simulator" as const,
      conversationId: `thread-${externalId}`,
    },
  };
  return { ...person, rights };
}

/** A voice note and a photo, as the media pipeline holds them to keep for code. */
function held() {
  // An M4A's own first bytes (`ftypM4A `), so the file reads as the recording it is.
  const voice = new Uint8Array([
    0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 1, 2, 3, 4,
  ]);
  const photo = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9,
  ]);
  return [
    {
      index: 0,
      bytes: voice,
      format: originalFormatOf(voice, { name: "note.m4a", kind: "voice" }),
    },
    {
      index: 1,
      bytes: photo,
      format: originalFormatOf(photo, { name: "photo.png", kind: "image" }),
    },
  ];
}

/** What is kept for code in a conversation, by the kind each manifest in the bucket says. */
async function keptKinds(conversationId: string) {
  const manifest = z.object({ kind: z.string() });
  const entries = await store.list(originalsPrefixOf(conversationId), ctl);
  const kinds = await Promise.all(
    entries
      .filter((entry) => entry.key.endsWith("/m"))
      .map(async (entry) => {
        const bytes = await store.get(entry.key, ctl);
        return bytes
          ? manifest.parse(JSON.parse(new TextDecoder().decode(bytes))).kind
          : "";
      })
  );
  return kinds.toSorted();
}

/** A photo of its own bytes, kept for code at a time; its kept name. */
async function keepAPhoto(conversationId: string, mark: number, at: number) {
  const bytes = new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    mark,
    mark,
    mark,
  ]);
  const { kept } = await keepTheirOriginals(
    [
      {
        index: 0,
        bytes,
        format: originalFormatOf(bytes, { name: "photo.png", kind: "image" }),
      },
    ],
    { conversationId },
    store,
    ctl,
    at
  );
  const [file] = kept;
  if (!file) throw new Error("not kept");
  return file.name;
}

/** The names of what is kept for code in a conversation, sorted. */
async function keptNames(conversationId: string) {
  return (await listOriginals(conversationId, store, ctl))
    .map(({ name }) => name)
    .toSorted();
}

/** Every object in the bucket where a file of theirs could be, whose bytes are these. */
async function objectsHolding(bytes: Uint8Array) {
  const entries = [
    ...(await store.list("originals", ctl)),
    ...(await store.list("uploads", ctl)),
  ];
  const holding = await Promise.all(
    entries.map(async (entry) => {
      const kept = await store.get(entry.key, ctl);
      return kept && Buffer.from(kept).equals(Buffer.from(bytes))
        ? [entry.key]
        : [];
    })
  );
  return holding.flat();
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "incognito-bucket-"));
  store = localFsDefinition.create({
    env: { BLOB_LOCAL_DIR: root },
    fetch: () => Promise.reject(new Error("no network")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

afterAll(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
});

describe("asking for it in a whole message", () => {
  it("reads each ask, and nothing longer or about something else", () => {
    expect(privacyRequestIn("go incognito")).toBe("incognito_on");
    expect(privacyRequestIn("Incognito mode please")).toBe("incognito_on");
    expect(privacyRequestIn("end incognito")).toBe("incognito_off");
    expect(privacyRequestIn("turn off incognito mode")).toBe("incognito_off");
    expect(privacyRequestIn("don't keep my voice notes")).toBe("voice_drop");
    expect(privacyRequestIn("Stop storing my voice messages anymore")).toBe(
      "voice_drop"
    );
    expect(privacyRequestIn("delete my voice notes")).toBe("voice_delete");
    expect(privacyRequestIn("keep my voice notes again")).toBe("voice_keep");
    for (const ordinary of [
      "what is incognito mode?",
      "is incognito safe for banking",
      "go incognito and find me cheap flights",
      "how do I delete voice notes on telegram",
      "don't keep my voice notes longer than a minute in the summary",
      "keep my voice notes",
      "delete everything",
    ]) {
      expect({ ordinary, kind: privacyRequestIn(ordinary) }).toEqual({
        ordinary,
        kind: undefined,
      });
    }
  });
});

describe("a 10-turn incognito session", () => {
  it("keeps 0 memory lines, health facts, filed items or files, and its end takes everything from it", async () => {
    const meera = await personNamed("meera-3");
    const { conversationId, userId, workspaceId, owner } = meera;
    const memoryBefore = await countRows(
      client,
      `SELECT count(*) n FROM memory_documents WHERE workspace_id = '${workspaceId}'`
    );
    await startIncognito(meera.rights, "rights:start");
    expect(told.at(-1)).toBe(`${copy.incognitoOn}\n${copy.incognitoStillKept}`);
    expect(await incognitoHere(conversationId)).toBe(true);
    expect(await incognitoAnywhere(userId)).toBe(true);
    expect(await whatTheyKeep(conversationId)).toEqual({
      anything: false,
      recordings: false,
    });

    // The turn as the inbound path marks it in incognito, and the memory that reads it.
    const auth = messagingAuth({
      userId,
      channel: "simulator",
      conversationId,
      conversation: meera.rights.conversation,
      market: "us",
      route: "chat",
      turnKey: "t",
      inboundId: 1n,
      subjectHash: meera.subject,
      incognito: true,
    });
    expect(incognitoOn({ current: auth, initiator: auth })).toBe(true);
    const memoryContext = {
      session: { id: "s", auth: { current: auth, initiator: auth } },
      memory: { scope: { key: "k" } },
      mode: "interactive",
    };
    // SAFETY: the provider reads only the session's auth and the scope's key from its context.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The framework's context, in the parts it reads.
    const tools = await workstreams.provider.tools(memoryContext as never);
    expect(tools && Object.keys(tools).toSorted()).toEqual([
      "find",
      "forget",
      "read",
    ]);

    const plane = {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        us: {
          ...controlPlane.markets.us,
          features: { ...controlPlane.markets.us?.features, monitors: true },
        },
      },
    };
    for (let turn = 1; turn <= 10; turn += 1) {
      const turnKey = `incognito-turn-${String(turn)}`;
      const trace = `incognito-trace-${String(turn)}`;
      // oxlint-disable-next-line eslint/no-await-in-loop -- Turns happen one after another.
      await run(
        `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, turn_key, trace_id)
         VALUES ($1, 'simulator', 'in', $2, 'received', $3, $4), ($1, 'simulator', 'out', $5, 'sent', $3, NULL)`,
        [
          conversationId,
          `secretword ${String(turn)}`,
          turnKey,
          trace,
          `reply secretword ${String(turn)}`,
        ]
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await run(
        `INSERT INTO conversation_turns (turn_key, conversation_id, market) VALUES ($1, $2, 'us')`,
        [turnKey, conversationId]
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await run(
        `INSERT INTO delivered_messages (channel, outcome, kind, trace_id, turn_key) VALUES ('simulator', 'native', 'text', $1, $2)`,
        [trace, turnKey]
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await run(
        `INSERT INTO message_sources (trace_id, source_kind, source_ref) VALUES ($1, 'page', 'ref')`,
        [trace]
      );
      // Counted as every turn is: a name, a number and closed labels.
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await run(
        `INSERT INTO telemetry_points (name, value, labels, at) VALUES ('turn.route', 1, '{"route":"chat","market":"us"}', now())`
      );
      // The inbox look comes round meanwhile, and files nothing for them.
      expect(
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await fileFromInbox({
          userId,
          market: "us",
          conversation: { conversationId, channel: "simulator" },
          subject: meera.subject,
          // SAFETY: the real plane with monitors on in the US, as a market's block turns them on.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The plane's own shape.
          plane: plane as never,
          now: Date.now(),
        })
      ).toBe(0);
    }
    expect(slotsTaken).toEqual([]);
    // A voice note and a photo sent in it are heard and read, and neither is kept for code.
    expect(
      (await keepTheirOriginals(held(), { conversationId }, store, ctl)).kept
    ).toEqual([]);
    expect(await keptKinds(conversationId)).toEqual([]);
    // Made, set up and started in it.
    const blobKey = `made/${randomUUID()}`;
    await store.put(
      blobKey,
      new TextEncoder().encode("secretword page"),
      { mediaType: "text/html" },
      ctl
    );
    await run(
      `INSERT INTO made_files (conversation_id, user_id, market, kind, format, title, name, media_type, blob_key, bytes, expires_at)
       VALUES ($1, $2, 'us', 'page', 'html', 'secretword', 'page.html', 'text/html', $3, 15, $4)`,
      [conversationId, userId, blobKey, later]
    );
    await run(
      `INSERT INTO scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, conversation_channel, conversation_id, timing)
       VALUES ($1, $2, 'remind me secretword', 'simulator', $3, '{"kind":"once","at":"2099-01-01T00:00:00.000Z"}'::jsonb)`,
      [workspaceId, owner, meera.rights.conversation.conversationId]
    );
    await run(
      `INSERT INTO monitors (workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, next_check_at, expires_at)
       VALUES ($1, $2, 'us', 'simulator', $3, 'page', 'secretword', '{"kind":"page","url":"https://example.com","when":"changes"}', now(), $4)`,
      [workspaceId, owner, conversationId, later]
    );
    const task = randomUUID();
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', 'secretword', 'secretword', 'secretword', 10, $5, 1000, 'trace', 'running')`,
      [task, conversationId, userId, meera.subject, later]
    );
    await run(
      `INSERT INTO action_cards (conversation_id, user_id, market, channel, subject_hash, tag, source, kind, card, expires_at)
       VALUES ($1, $2, 'us', 'simulator', $3, 'ac1', 'forward', 'list', '{"words":"secretword"}', $4)`,
      [conversationId, userId, meera.subject, later]
    );

    const holdingBefore = await tablesHolding(client, "secretword");
    expect(holdingBefore).toEqual(
      expect.arrayContaining([
        "action_cards",
        "background_tasks",
        "conversation_messages",
        "made_files",
        "monitors",
        "scheduled_agent_jobs",
      ])
    );
    const ended: string[] = [];
    await endIncognito({
      person: meera.rights,
      key: "rights:end",
      endSession: (id) => {
        ended.push(id);
        return Promise.resolve();
      },
    });
    expect(ended).toEqual([conversationId]);
    expect(cancelled).toEqual([task]);
    // Nothing of it is left anywhere, an auditor's scan of every table says, and its page's bytes
    // are gone from the store.
    expect(await tablesHolding(client, "secretword")).toEqual([]);
    expect(await store.get(blobKey, ctl)).toBeUndefined();
    expect(
      await Promise.all(
        ["conversation_turns", "delivered_messages"].map((table) =>
          countRows(
            client,
            `SELECT count(*) n FROM ${table} WHERE turn_key LIKE 'incognito-turn-%'`
          )
        )
      )
    ).toEqual([0, 0]);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM message_sources WHERE trace_id LIKE 'incognito-trace-%'`
      )
    ).toBe(0);
    // What came before it is still theirs, and 0 memory lines, health facts or filed items came
    // from it.
    expect(await tablesHolding(client, "meera-3before")).toEqual(
      expect.arrayContaining(["conversation_messages", "memory_documents"])
    );
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM memory_documents WHERE workspace_id = '${workspaceId}'`
      )
    ).toBe(memoryBefore);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM memory_documents WHERE workspace_id = '${workspaceId}' AND content LIKE '%secretword%'`
      )
    ).toBe(0);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM filed_items WHERE user_id = '${userId}'`
      )
    ).toBe(0);
    // The turns are still counted, with no words.
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM telemetry_points WHERE name = 'turn.route'`
      )
    ).toBe(10);
    expect(told.at(-1)).toBe(
      "Incognito is off, and everything from it is deleted: 20 messages, 1 files or pages, 2 things you set up and 1 jobs. From now on I remember as usual."
    );
    expect(await incognitoHere(conversationId)).toBe(false);
    // Once it is over the inbox look comes back to them, and whatever they send is kept again.
    await fileFromInbox({
      userId,
      market: "us",
      conversation: { conversationId, channel: "simulator" },
      subject: meera.subject,
      // SAFETY: as above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The plane's own shape.
      plane: plane as never,
      now: Date.now(),
    });
    expect(slotsTaken).toEqual([meera.subject]);
    expect(await whatTheyKeep(conversationId)).toEqual({
      anything: true,
      recordings: true,
    });
  });

  it("ends by itself a day after their last message in it, and says so once on the next one", async () => {
    const ravi = await personNamed("ravi-3");
    const quiet = await personNamed("quiet-3");
    await startIncognito(ravi.rights, "rights:start");
    await startIncognito(quiet.rights, "rights:start");
    const dayAndMore = new Date(Date.now() - 25 * 3_600_000).toISOString();
    await run(
      `UPDATE incognito_windows SET started_at = $1 WHERE conversation_id = $2`,
      [new Date(Date.now() - 26 * 3_600_000).toISOString(), ravi.conversationId]
    );
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at) VALUES ($1, 'simulator', 'in', 'raviword', 'received', $2)`,
      [ravi.conversationId, dayAndMore]
    );
    // Everything said there is that old, the fixture's own first message included.
    await run(
      `UPDATE conversation_messages SET created_at = $1 WHERE conversation_id = $2`,
      [dayAndMore, ravi.conversationId]
    );
    // The other one had a message an hour ago, so it is still on.
    await run(
      `UPDATE incognito_windows SET started_at = $1 WHERE conversation_id = $2`,
      [
        new Date(Date.now() - 26 * 3_600_000).toISOString(),
        quiet.conversationId,
      ]
    );
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at) VALUES ($1, 'simulator', 'in', 'quietword', 'received', $2)`,
      [quiet.conversationId, new Date(Date.now() - 3_600_000).toISOString()]
    );
    const ended: string[] = [];
    expect(
      await endLapsedIncognito((_channel, id) => {
        ended.push(id);
        return Promise.resolve();
      })
    ).toBe(1);
    expect(failures).toEqual([]);
    expect(ended).toEqual([ravi.conversationId]);
    expect(await tablesHolding(client, "raviword")).toEqual([]);
    expect(await incognitoHere(ravi.conversationId)).toBe(false);
    expect(await incognitoHere(quiet.conversationId)).toBe(true);
    expect(await sayLapsedIncognito(ravi.rights, "rights:next")).toBe(true);
    expect(told.at(-1)).toBe(copy.incognitoLapsed);
    expect(await sayLapsedIncognito(ravi.rights, "rights:after")).toBe(false);
  });

  it("is only for their own chat, and a legal hold keeps its words as they were", async () => {
    const asha = await personNamed("asha-3");
    await run(
      `INSERT INTO group_chats (channel, provider_conversation_id, owner_user_id, owner_subject_hash, market)
       VALUES ('simulator', $1, $2, $3, 'us')`,
      [asha.rights.conversation.conversationId, asha.userId, asha.subject]
    );
    expect(await startIncognito(asha.rights, "rights:group")).toBe("refused");
    expect(told.at(-1)).toBe(copy.incognitoInGroup);
    expect(await incognitoHere(asha.conversationId)).toBe(false);
    await run(`DELETE FROM group_chats WHERE owner_user_id = $1`, [
      asha.userId,
    ]);
    expect(await startIncognito(asha.rights, "rights:start")).toBe("opened");
    expect(await startIncognito(asha.rights, "rights:again")).toBe("already");
    expect(told.at(-1)).toBe(copy.incognitoAlreadyOn);
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status) VALUES ($1, 'simulator', 'in', 'ashaheld', 'received')`,
      [asha.conversationId]
    );
    await run(`INSERT INTO audit_legal_holds (reason_code) VALUES ('counsel')`);
    try {
      await endIncognito({
        person: asha.rights,
        key: "rights:end",
        endSession: () => Promise.resolve(),
      });
      expect(told.at(-1)).toBe(copy.incognitoOnHold);
      expect(await tablesHolding(client, "ashaheld")).toEqual([
        "conversation_messages",
      ]);
      expect(await incognitoHere(asha.conversationId)).toBe(false);
    } finally {
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
  });
});

describe("a window a legal hold kept (finding 120)", () => {
  it("goes once the hold ends, and nothing said after the window does", async () => {
    const mei = await personNamed("mei-120");
    await startIncognito(mei.rights, "rights:start");
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status) VALUES ($1, 'simulator', 'in', 'meiheld', 'received')`,
      [mei.conversationId]
    );
    await run(`INSERT INTO audit_legal_holds (reason_code) VALUES ('counsel')`);
    try {
      await endIncognito({
        person: mei.rights,
        key: "rights:end",
        endSession: () => Promise.resolve(),
      });
      expect(told.at(-1)).toBe(copy.incognitoOnHold);
      // Still held: the sweep leaves it as it was.
      await deleteReleasedIncognito();
      expect(await tablesHolding(client, "meiheld")).toEqual([
        "conversation_messages",
      ]);
    } finally {
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at) VALUES ($1, 'simulator', 'in', 'meiafter', 'received', $2)`,
      [mei.conversationId, new Date(Date.now() + 60_000).toISOString()]
    );
    await deleteReleasedIncognito();
    expect(
      await tablesHolding(client, "meiheld"),
      "the hold ended and the window's words stayed"
    ).toEqual([]);
    expect(await tablesHolding(client, "meiafter")).toEqual([
      "conversation_messages",
    ]);
  });

  // The cause of the case above's flake (am-proof, AMH23): the window's end was this process's
  // clock and its words' times the database's, rounded to the millisecond, and the end was not in
  // the window, so a word written in the same millisecond as the end (about one run in six here)
  // fell after it and stayed. Held here on one frozen millisecond, which this database's clock
  // follows, so it happens every run.
  it("goes once the hold ends with a word written in the same millisecond as the end", async () => {
    const lin = await personNamed("lin-120");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now());
    try {
      await startIncognito(lin.rights, "rights:start");
      await run(
        `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status) VALUES ($1, 'simulator', 'in', 'linheld', 'received')`,
        [lin.conversationId]
      );
      await run(
        `INSERT INTO audit_legal_holds (reason_code) VALUES ('counsel')`
      );
      await endIncognito({
        person: lin.rights,
        key: "rights:end",
        endSession: () => Promise.resolve(),
      });
    } finally {
      vi.useRealTimers();
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
    expect(told.at(-1)).toBe(copy.incognitoOnHold);
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at) VALUES ($1, 'simulator', 'in', 'linafter', 'received', $2)`,
      [lin.conversationId, new Date(Date.now() + 60_000).toISOString()]
    );
    await deleteReleasedIncognito();
    expect(
      await tablesHolding(client, "linheld"),
      "the window's words fell after an end read off another clock"
    ).toEqual([]);
    expect(await tablesHolding(client, "linafter")).toEqual([
      "conversation_messages",
    ]);
  });

  it("never says a hold keeps it when the hold could not be read, and deletes it once it can be", async () => {
    const jun = await personNamed("jun-120");
    await startIncognito(jun.rights, "rights:start");
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status) VALUES ($1, 'simulator', 'in', 'junkept', 'received')`,
      [jun.conversationId]
    );
    await run(`ALTER TABLE audit_legal_holds RENAME TO audit_legal_holds_away`);
    try {
      await endIncognito({
        person: jun.rights,
        key: "rights:end",
        endSession: () => Promise.resolve(),
      });
    } finally {
      await run(
        `ALTER TABLE audit_legal_holds_away RENAME TO audit_legal_holds`
      );
    }
    expect(told.at(-1), "a database error was told as a legal hold").toBe(
      copy.incognitoHoldUnread
    );
    expect(await tablesHolding(client, "junkept")).toEqual([
      "conversation_messages",
    ]);
    await deleteReleasedIncognito();
    expect(await tablesHolding(client, "junkept")).toEqual([]);
  });
});

describe("windows a hold kept, many at once (S2's sibling)", () => {
  /** A window that ended under a hold, as the row the door keeps for it. */
  async function aHeldWindow(
    them: Awaited<ReturnType<typeof personNamed>>,
    startedAt: Date
  ) {
    await run(
      `INSERT INTO incognito_holds (conversation_id, user_id, subject_hash, market, channel, started_at, ended_at, created_at)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $5, $4)`,
      [
        them.conversationId,
        them.userId,
        them.subject,
        startedAt.toISOString(),
        new Date(startedAt.getTime() + 60_000).toISOString(),
      ]
    );
  }

  it("reaches a window released later, however many stay held before it", async () => {
    const stillHeld = await personNamed("held-s2i");
    const freed = await personNamed("freed-s2i");
    const { rows } = await client.query(
      `INSERT INTO audit_subjects (subject_hash) VALUES ($1) RETURNING subject_id`,
      [stillHeld.subject]
    );
    const [subject] = z.array(z.object({ subject_id: z.string() })).parse(rows);
    await run(
      `INSERT INTO audit_legal_holds (subject_id, reason_code) VALUES ($1, 'counsel')`,
      [subject?.subject_id]
    );
    try {
      for (let index = 0; index < 6; index += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Six windows, in order.
        await aHeldWindow(
          stillHeld,
          new Date(Date.now() - (90 - index) * 86_400_000)
        );
      }
      const startedAt = new Date(Date.now() - 30 * 86_400_000);
      await run(
        `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at) VALUES ($1, 'simulator', 'in', 'freedinside', 'received', $2)`,
        [
          freed.conversationId,
          new Date(startedAt.getTime() + 1000).toISOString(),
        ]
      );
      await aHeldWindow(freed, startedAt);
      await deleteReleasedIncognito();
      await deleteReleasedIncognito();
      expect(
        await tablesHolding(client, "freedinside"),
        "five windows still held before it kept a released window from ever being read"
      ).toEqual([]);
      expect(
        await countRows(
          client,
          `SELECT count(*) n FROM incognito_holds WHERE user_id = '${stillHeld.userId}'`
        )
      ).toBe(6);
    } finally {
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
  });

  it("reaches a released window behind five whose code project cannot be finished yet (B2V6)", async () => {
    const stuck = await personNamed("stuck-b2v6");
    const freed = await personNamed("freed-b2v6");
    const prefixes = workspacePrefixesOf(stuck.conversationId);
    for (let index = 0; index < 5; index += 1) {
      const startedAt = new Date(Date.now() - (90 - index) * 86_400_000);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Five windows, in order.
      await aHeldWindow(stuck, startedAt);
      const task = randomUUID();
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await run(
        `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status)
         VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'code', 'chart it', 'chart it', 'chart it', 10, $5, 1000, 'trace', 'done')`,
        [task, stuck.conversationId, stuck.userId, stuck.subject, later]
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await run(
        `INSERT INTO compute_jobs (task_id, conversation_id, started_at) VALUES ($1, $2, $3)`,
        [
          task,
          stuck.conversationId,
          new Date(startedAt.getTime() + 1000).toISOString(),
        ]
      );
    }
    const startedAt = new Date(Date.now() - 30 * 86_400_000);
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at) VALUES ($1, 'simulator', 'in', 'freedb2v6', 'received', $2)`,
      [freed.conversationId, new Date(startedAt.getTime() + 1000).toISOString()]
    );
    await aHeldWindow(freed, startedAt);
    const real = store;
    // The stuck person's project folders will not go yet; everything else does.
    store = {
      ...real,
      deletePrefix: (prefix, given) =>
        prefixes.some((each) => prefix.startsWith(each))
          ? Promise.reject(new Error("The store is down."))
          : real.deletePrefix(prefix, given),
    };
    try {
      await deleteReleasedIncognito();
      await deleteReleasedIncognito();
    } finally {
      store = real;
    }
    expect(
      await tablesHolding(client, "freedb2v6"),
      "five windows whose project could not be finished stayed first in line, so a released window was never read"
    ).toEqual([]);
  });

  it("reaches a released window behind five whose release breaks partway (B2V4's incognito half)", async () => {
    const broken = await personNamed("broken-b2v4");
    const freed = await personNamed("freed-b2v4");
    for (let index = 0; index < 5; index += 1) {
      const startedAt = new Date(Date.now() - (90 - index) * 86_400_000);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Five windows, in order.
      await aHeldWindow(broken, startedAt);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await run(
        `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at) VALUES ($1, 'simulator', 'in', 'brokenb2v4', 'received', $2)`,
        [
          broken.conversationId,
          new Date(startedAt.getTime() + 1000).toISOString(),
        ]
      );
    }
    const startedAt = new Date(Date.now() - 30 * 86_400_000);
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at) VALUES ($1, 'simulator', 'in', 'freedb2v4', 'received', $2)`,
      [freed.conversationId, new Date(startedAt.getTime() + 1000).toISOString()]
    );
    await aHeldWindow(freed, startedAt);
    // The broken person's messages cannot be deleted: each of their releases throws partway.
    await run(
      `CREATE FUNCTION refuse_b2v4() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF OLD.conversation_id = '${broken.conversationId}' THEN
           RAISE EXCEPTION 'the database refused this delete';
         END IF;
         RETURN OLD;
       END $$`
    );
    await run(
      `CREATE TRIGGER refuse_b2v4 BEFORE DELETE ON conversation_messages FOR EACH ROW EXECUTE FUNCTION refuse_b2v4()`
    );
    try {
      await deleteReleasedIncognito();
      await deleteReleasedIncognito();
    } finally {
      await run(`DROP TRIGGER refuse_b2v4 ON conversation_messages`);
      await run(`DROP FUNCTION refuse_b2v4()`);
    }
    expect(
      failures.some((line) => line.startsWith("held incognito: ")),
      "no release broke, so this case proves nothing"
    ).toBe(true);
    expect(
      await tablesHolding(client, "freedb2v4"),
      "five windows whose release broke stayed first in line, so a released window was never read"
    ).toEqual([]);
  });

  it("takes the files kept in the window once released, and none from before it or after it (SF10)", async () => {
    const noor = await personNamed("noor-sf10");
    const { conversationId } = noor;
    const startedAt = new Date(Date.now() - 2 * 3_600_000);
    const before = await keepAPhoto(
      conversationId,
      1,
      Date.now() - 3 * 3_600_000
    );
    await keepAPhoto(conversationId, 2, startedAt.getTime() + 10_000);
    const after = await keepAPhoto(conversationId, 3, Date.now() - 30 * 60_000);
    await aHeldWindow(noor, startedAt);
    // A code job in the window wrote into the chat's project.
    const task = randomUUID();
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'code', 'chart it', 'chart it', 'chart it', 10, $5, 1000, 'trace', 'done')`,
      [task, conversationId, noor.userId, noor.subject, later]
    );
    await run(
      `INSERT INTO compute_jobs (task_id, conversation_id, started_at) VALUES ($1, $2, $3)`,
      [
        task,
        conversationId,
        new Date(startedAt.getTime() + 20_000).toISOString(),
      ]
    );
    const [project] = workspacePrefixesOf(conversationId);
    await store.put(`${project ?? ""}/copy`, new Uint8Array([1]), {}, ctl);
    await deleteReleasedIncognito();
    expect(
      await keptNames(conversationId),
      "the release took a file from outside the window, or left the one inside it"
    ).toEqual([after, before].toSorted());
    expect(await store.list(project ?? "", ctl)).toEqual([]);
  });

  it("reads no held window at all while a hold on everything stands", async () => {
    const kim = await personNamed("kim-s2i");
    await aHeldWindow(kim, new Date(Date.now() - 30 * 86_400_000));
    await run(`INSERT INTO audit_legal_holds (reason_code) VALUES ('counsel')`);
    try {
      expect(await heldIncognito(database, 5)).toEqual([]);
    } finally {
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
    await deleteReleasedIncognito();
  });
});

describe("a window that ended by itself with files still going (finding 66's sibling)", () => {
  it("is said as files still being removed, never as everything deleted", async () => {
    const ola = await personNamed("ola-66");
    const { conversationId, userId } = ola;
    await startIncognito(ola.rights, "rights:start");
    const old = new Date(Date.now() - 26 * 3_600_000).toISOString();
    await run(
      `UPDATE incognito_windows SET started_at = $1 WHERE conversation_id = $2`,
      [old, conversationId]
    );
    await run(
      `UPDATE conversation_messages SET created_at = $1 WHERE conversation_id = $2`,
      [old, conversationId]
    );
    const blobKey = `made/${randomUUID()}`;
    await run(
      `INSERT INTO made_files (conversation_id, user_id, market, kind, format, title, name, media_type, blob_key, bytes, expires_at, created_at)
       VALUES ($1, $2, 'us', 'page', 'html', 'a page', 'page.html', 'text/html', $3, 4, $4, $5)`,
      [conversationId, userId, blobKey, later, old]
    );
    const real = store;
    store = {
      ...real,
      delete: () => Promise.reject(new Error("The store is down.")),
    };
    try {
      await endLapsedIncognito(() => Promise.resolve());
    } finally {
      store = real;
    }
    expect(await sayLapsedIncognito(ola.rights, "rights:next")).toBe(true);
    expect(told.at(-1), "it said everything went while a file stayed").toBe(
      copy.incognitoLapsedPending
    );
  });
});

describe("an incognito end whose bytes could not all go (finding 66)", () => {
  it("keeps the made file's row past its time for the purge, and says files are still being removed", async () => {
    const lin = await personNamed("lin-66");
    const { conversationId, userId } = lin;
    await startIncognito(lin.rights, "rights:start");
    const blobKey = `made/${randomUUID()}`;
    await store.put(
      blobKey,
      new TextEncoder().encode("page"),
      { mediaType: "text/html" },
      ctl
    );
    await run(
      `INSERT INTO made_files (conversation_id, user_id, market, kind, format, title, name, media_type, blob_key, bytes, expires_at)
       VALUES ($1, $2, 'us', 'page', 'html', 'a page', 'page.html', 'text/html', $3, 4, $4)`,
      [conversationId, userId, blobKey, later]
    );
    const real = store;
    store = {
      ...real,
      delete: () => Promise.reject(new Error("The store is down.")),
    };
    try {
      await endIncognito({
        person: lin.rights,
        key: "rights:end",
        endSession: () => Promise.resolve(),
      });
    } finally {
      store = real;
    }
    expect(told.at(-1), "it said everything went while a file stayed").toBe(
      copy.incognitoOffPending
    );
    const { rows } = await client.query<{ expires_at: Date }>(
      `SELECT expires_at FROM made_files WHERE blob_key = $1`,
      [blobKey]
    );
    expect(rows, "the row that finds the bytes was gone").toHaveLength(1);
    expect(rows[0]?.expires_at.getTime()).toBeLessThanOrEqual(Date.now());
  });
});

describe("an incognito code job (F48)", () => {
  it("an incognito job leaves no snapshot, and a reply in flight at its end is dropped", async () => {
    const asha = await personNamed("asha-48");
    const { conversationId, userId } = asha;
    // Their project from before the window: a code job then wrote into it too.
    const prefixes = workspacePrefixesOf(conversationId);
    for (const [at, prefix] of prefixes.entries()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A few objects, in order.
      await store.put(
        `${prefix}/before-${String(at)}`,
        new Uint8Array([1]),
        {},
        ctl
      );
    }
    await startIncognito(asha.rights, "rights:start-48");
    // A code job in the window, as `startJob` records one, writing into the same project.
    const task = randomUUID();
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'code', 'chart it', 'chart it', 'chart it', 10, $5, 1000, 'trace', 'running')`,
      [task, conversationId, userId, asha.subject, later]
    );
    await run(
      `INSERT INTO compute_jobs (task_id, conversation_id) VALUES ($1, $2)`,
      [task, conversationId]
    );
    for (const prefix of prefixes) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await store.put(
        `${prefix}/incognito-snapshot`,
        new Uint8Array([2]),
        {},
        ctl
      );
    }
    // A turn that ran in the window, whose reply is still being written when it ends.
    const auth = messagingAuth({
      userId,
      channel: "simulator",
      conversationId,
      conversation: asha.rights.conversation,
      market: "us",
      route: "chat",
      turnKey: "t-48",
      inboundId: 1n,
      subjectHash: asha.subject,
      incognito: true,
    });
    const inFlight = turnAttributes({ current: auth, initiator: auth });
    expect(inFlight?.incognito).toBe(true);
    expect(await incognitoEndedSinceTurn(inFlight ?? { conversationId })).toBe(
      false
    );
    await endIncognito({
      person: asha.rights,
      key: "rights:end-48",
      endSession: () => Promise.resolve(),
    });
    // No snapshot of the window is left in the chat's project, which goes whole.
    const left = (
      await Promise.all(prefixes.map((prefix) => store.list(prefix, ctl)))
    ).flat();
    expect(left.map((entry) => entry.key)).toEqual([]);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM compute_jobs WHERE conversation_id = '${conversationId}'`
      )
    ).toBe(0);
    // The reply in flight is dropped, never sent or kept; a turn from outside incognito is not.
    expect(await incognitoEndedSinceTurn(inFlight ?? { conversationId })).toBe(
      true
    );
    expect(
      await incognitoEndedSinceTurn({ conversationId, incognito: false })
    ).toBe(false);
  });

  it("says a code project it could not finish deleting, never that everything went (finding 39)", async () => {
    const mira = await personNamed("mira-39");
    const { conversationId, userId } = mira;
    const prefixes = workspacePrefixesOf(conversationId);
    await startIncognito(mira.rights, "rights:start-39");
    const task = randomUUID();
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'code', 'chart it', 'chart it', 'chart it', 10, $5, 1000, 'trace', 'running')`,
      [task, conversationId, userId, mira.subject, later]
    );
    await run(
      `INSERT INTO compute_jobs (task_id, conversation_id) VALUES ($1, $2)`,
      [task, conversationId]
    );
    const real = store;
    // The project's folders will not go; everything else does.
    store = {
      ...real,
      deletePrefix: (prefix, given) =>
        prefixes.some((each) => prefix.startsWith(each))
          ? Promise.reject(new Error("The store is down."))
          : real.deletePrefix(prefix, given),
    };
    try {
      await endIncognito({
        person: mira.rights,
        key: "rights:end-39",
        endSession: () => Promise.resolve(),
      });
    } finally {
      store = real;
    }
    expect(
      told.at(-1),
      "it said everything went while a code project stayed"
    ).toBe(copy.incognitoOffIncomplete);
  });

  it("a file that reached their store in the window goes at its end, and one from before stays (SF6)", async () => {
    const tara = await personNamed("tara-sf6");
    const { conversationId } = tara;
    const [photo] = held().slice(1);
    if (!photo) throw new Error("no photo");
    await keepTheirOriginals(
      [photo],
      { conversationId },
      store,
      ctl,
      Date.now() - 20 * 60_000
    );
    await startIncognito(tara.rights, "rights:start-sf6");
    // A link's upload is sealed without a message, so the window's own keep check never saw it.
    const upload = uploadFolder(conversationId);
    const bytes = new TextEncoder().encode("%PDF-1.4 a statement");
    await store.put(partKey(upload, 0), bytes, {}, ctl);
    const sealed = await sealUpload(
      {
        folder: upload,
        parts: 1,
        bytes: bytes.byteLength,
        formatOf: (head) =>
          originalFormatOf(head, { name: "statement.pdf", kind: "document" }),
      },
      store,
      ctl
    );
    expect(sealed).toBeDefined();
    expect(await keptKinds(conversationId)).toEqual(["image", "pdf"]);
    await endIncognito({
      person: tara.rights,
      key: "rights:end-sf6",
      endSession: () => Promise.resolve(),
    });
    expect(
      await keptKinds(conversationId),
      "a file kept in the window outlived its end"
    ).toEqual(["image"]);
  });

  it("a code job in the window takes the project's copies and the window's files, and a file from before stays (SF10)", async () => {
    const lia = await personNamed("lia-sf10");
    const { conversationId, userId } = lia;
    const before = await keepAPhoto(
      conversationId,
      4,
      Date.now() - 20 * 60_000
    );
    await startIncognito(lia.rights, "rights:start-sf10");
    const task = randomUUID();
    await run(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'code', 'chart it', 'chart it', 'chart it', 10, $5, 1000, 'trace', 'running')`,
      [task, conversationId, userId, lia.subject, later]
    );
    await run(
      `INSERT INTO compute_jobs (task_id, conversation_id) VALUES ($1, $2)`,
      [task, conversationId]
    );
    const [project] = workspacePrefixesOf(conversationId);
    await store.put(
      `${project ?? ""}/incognito-copy`,
      new Uint8Array([2]),
      {},
      ctl
    );
    const upload = uploadFolder(conversationId);
    const bytes = new TextEncoder().encode("%PDF-1.4 a window statement");
    await store.put(partKey(upload, 0), bytes, {}, ctl);
    await sealUpload(
      {
        folder: upload,
        parts: 1,
        bytes: bytes.byteLength,
        formatOf: (head) =>
          originalFormatOf(head, { name: "statement.pdf", kind: "document" }),
      },
      store,
      ctl
    );
    await endIncognito({
      person: lia.rights,
      key: "rights:end-sf10",
      endSession: () => Promise.resolve(),
    });
    expect(
      await keptNames(conversationId),
      "the window's job took a file sent before the window"
    ).toEqual([before]);
    expect(await store.list(project ?? "", ctl)).toEqual([]);
  });

  it("a chat with no code job in the window keeps its project", async () => {
    const ravi = await personNamed("ravi-48");
    const { conversationId } = ravi;
    const [project] = workspacePrefixesOf(conversationId);
    await store.put(`${project ?? ""}/kept`, new Uint8Array([1]), {}, ctl);
    await startIncognito(ravi.rights, "rights:start-48b");
    await endIncognito({
      person: ravi.rights,
      key: "rights:end-48b",
      endSession: () => Promise.resolve(),
    });
    expect(
      (await store.list(project ?? "", ctl)).map((entry) => entry.key)
    ).toHaveLength(1);
  });
});

describe("don't keep my voice notes", () => {
  it("keeps 0 audio once chosen, in the store or the database, and deletes what was kept", async () => {
    const dev = await personNamed("dev-3");
    const { conversationId } = dev;
    // Before they choose, where code is on, a voice note is kept for a code job, as it was.
    await keepTheirOriginals(held(), { conversationId }, store, ctl);
    expect(await keptKinds(conversationId)).toEqual(["audio", "image"]);
    await answerVoiceAsk({
      person: dev.rights,
      key: "rights:voice",
      ask: "voice_drop",
    });
    expect(told.at(-1)).toBe(
      copy.voiceNotKeptDeleted.replaceAll("{{count}}", "1")
    );
    expect(await keptKinds(conversationId)).toEqual(["image"]);
    // From then on: heard, and never kept.
    const audio = held()[0];
    const sha = audio
      ? createHash("sha256").update(audio.bytes).digest("hex")
      : "";
    await keepTheirOriginals(held(), { conversationId }, store, ctl);
    expect(await keptKinds(conversationId)).toEqual(["image"]);
    // Nothing in the bucket holds its bytes, and no row in the database holds its hash.
    expect(audio ? await objectsHolding(audio.bytes) : ["no audio"]).toEqual(
      []
    );
    expect(await tablesHolding(client, sha)).toEqual([]);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM privacy_choices WHERE user_id = '${dev.userId}' AND voice_audio = 'drop'`
      )
    ).toBe(1);
    // "keep my voice notes again" turns it back, and "delete my voice notes" takes what was kept.
    await answerVoiceAsk({
      person: dev.rights,
      key: "rights:voice",
      ask: "voice_keep",
    });
    expect(told.at(-1)).toBe(copy.voiceKeptAgain.replaceAll("{{days}}", "7"));
    await keepTheirOriginals(held(), { conversationId }, store, ctl);
    expect(await keptKinds(conversationId)).toEqual(["audio", "image"]);
    await answerVoiceAsk({
      person: dev.rights,
      key: "rights:voice",
      ask: "voice_delete",
    });
    expect(told.at(-1)).toBe(copy.voiceDeleted.replaceAll("{{count}}", "1"));
    expect(await keptKinds(conversationId)).toEqual(["image"]);
    await answerVoiceAsk({
      person: dev.rights,
      key: "rights:voice",
      ask: "voice_delete",
    });
    expect(told.at(-1)).toBe(copy.voiceNoneKept);
  });
  it("says it could not delete them when the store refuses, never that none are kept (finding 67)", async () => {
    const ivo = await personNamed("ivo-67");
    await keepTheirOriginals(
      held(),
      { conversationId: ivo.conversationId },
      store,
      ctl
    );
    const real = store;
    store = {
      ...real,
      deletePrefix: () => Promise.reject(new Error("The store is down.")),
    };
    try {
      await answerVoiceAsk({
        person: ivo.rights,
        key: "rights:voice",
        ask: "voice_delete",
      });
    } finally {
      store = real;
    }
    expect(told.at(-1), "a refused delete read as nothing kept").toBe(
      copy.voiceDeleteFailed
    );
  });

  it("keeps 0 video audio once chosen, and deletes a video kept before it (F33, SFC1)", async () => {
    const tara = await personNamed("tara-33");
    const { conversationId } = tara;
    // An MP4's own first bytes (`ftypisom`), so the file reads as the video it is.
    const film = new Uint8Array([
      0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0,
      7, 7, 7,
    ]);
    const withVideo = () => [
      ...held(),
      {
        index: 2,
        bytes: film,
        format: originalFormatOf(film, { name: "clip.mp4", kind: "video" }),
      },
    ];
    await keepTheirOriginals(withVideo(), { conversationId }, store, ctl);
    expect(await keptKinds(conversationId)).toEqual([
      "audio",
      "image",
      "video",
    ]);
    await answerVoiceAsk({
      person: tara.rights,
      key: "rights:voice",
      ask: "voice_drop",
    });
    // The voice note and the video both carried their voice, and both are gone.
    expect(told.at(-1)).toBe(
      copy.voiceNotKeptDeleted.replaceAll("{{count}}", "2")
    );
    expect(await keptKinds(conversationId)).toEqual(["image"]);
    // From then on a video is looked at and heard, and its bytes are never kept.
    await keepTheirOriginals(withVideo(), { conversationId }, store, ctl);
    expect(await keptKinds(conversationId)).toEqual(["image"]);
    expect(await objectsHolding(film)).toEqual([]);
    const sha = createHash("sha256").update(film).digest("hex");
    expect(await tablesHolding(client, sha)).toEqual([]);
  });
});

describe("a mail they wrote to their agent in the window (SXR9)", () => {
  it("goes at its end with its line and everything its row kept, and one from before the window stays", async () => {
    const neha = await personNamed("neha-mail");
    /** A mail taken as their message (EMC1), its answer not gone yet, kept as `takeAsMessage` keeps it. */
    const mailRow = (sourceId: string, subject: string, at?: string) =>
      run(
        `INSERT INTO agent_mail_messages (user_id, source_id, conversation_id, provider_event_id, reply_to, message_id, subject, expires_at, created_at)
         VALUES ($1, $2, $3, $4, 'neha@example.com', $5, $6, now() + interval '1 day', COALESCE($7::timestamptz, now()))`,
        [
          neha.userId,
          sourceId,
          neha.conversationId,
          `simulator:agent-mail:${sourceId}`,
          `<${sourceId}@mail.example.com>`,
          subject,
          at ?? null,
        ]
      );
    await mailRow(
      "em_before_window",
      "Before the window",
      new Date(Date.now() - 3_600_000).toISOString()
    );
    expect(await startIncognito(neha.rights, "rights:start")).toBe("opened");
    await mailRow("em_in_window", "Re: the nehamail trip");
    await run(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, provider_event_id) VALUES ($1, 'simulator', 'in', 'nehamail plans', 'received', 'simulator:agent-mail:em_in_window')`,
      [neha.conversationId]
    );
    await endIncognito({
      person: neha.rights,
      key: "rights:end",
      endSession: () => Promise.resolve(),
    });
    expect(await tablesHolding(client, "nehamail")).toEqual([]);
    const { rows } = await client.query<{ source_id: string }>(
      `SELECT source_id FROM agent_mail_messages WHERE user_id = $1`,
      [neha.userId]
    );
    expect(rows.map((row) => row.source_id)).toEqual(["em_before_window"]);
  });
});
