/**
 * A file they sent earlier, for a code job about it when nothing is attached now (decisions SF1 to
 * SF3): our code picks it from this chat's own kept files by the kind the coordinator named (or the
 * kept name a turn's note gave it), the newest of that kind; it never reaches into another person's
 * chat, a group's, or a file past its days; and the job's own record carries its ref into the code
 * agent's brief whether or not the relay copied it. On real SQL and an in-memory bucket, with
 * made-up people and files only.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import type { BlobEntry } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import type { OriginalFormat } from "@core/media/originals";
import { groupChats } from "@db/schema/groups";
import { conversationMessages } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import { readTask } from "@db/services/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "../helpers/living-world";
import { deployedBody } from "@config/prompts/seeds";

interface World {
  store: object | undefined;
}
const world = vi.hoisted((): World => ({ store: undefined }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
    stackFor: () => ({ blob: world.store }),
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { keepTheirOriginals } = await import("@agent/lib/media/originals");
const earlier = await import("@agent/lib/compute/workspace/earlier");
const { workspaceBriefOf } = await import("@agent/lib/compute/workspace/brief");
const { readWorkspace } = await import("@agent/lib/compute/workspace/places");
const { taskWorkerAuth } = await import("@agent/lib/orchestration/identity");
const { seedPrompts } = await import("@tests/helpers/prompts");

/** One of the earlier file's lines, a seed's piece since PRG303, as the deployed seeds word it. */
function lineText(line: ReturnType<typeof earlier.earlierFileGoneLine>) {
  return seedPrompts.piece(line.seed).text;
}

const day = 86_400_000;
const start = Date.now();

function memoryStore() {
  const objects = new Map<string, { bytes: Uint8Array; modifiedAt: number }>();
  return {
    put(key: string, bytes: Uint8Array) {
      objects.set(key, { bytes, modifiedAt: start });
      return Promise.resolve();
    },
    get: (key: string) => Promise.resolve(objects.get(key)?.bytes),
    delete(key: string) {
      objects.delete(key);
      return Promise.resolve();
    },
    list: (prefix: string) =>
      Promise.resolve(
        [...objects]
          .filter(([key]) => key.startsWith(`${prefix}/`))
          .map(([key, value]): BlobEntry => ({
            key,
            bytes: value.bytes.length,
            modifiedAt: value.modifiedAt,
          }))
      ),
    deletePrefix() {
      return Promise.resolve(0);
    },
  };
}
type Store = ReturnType<typeof memoryStore>;

const ctl = { market: "in", signal: AbortSignal.timeout(60_000) };

const pdf: OriginalFormat = {
  kind: "pdf",
  mediaType: "application/pdf",
  extension: "pdf",
};
const photo: OriginalFormat = {
  kind: "image",
  mediaType: "image/jpeg",
  extension: "jpg",
};
const sheet: OriginalFormat = {
  kind: "sheet",
  mediaType: "text/csv",
  extension: "csv",
};

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

let people = 0;
/** A person with a direct chat and a group they own. */
async function person() {
  people += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: `earlier-${String(people)}`,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `earlier-${String(people)}@example.invalid`,
  });
  const userId = identity.userId;
  const chat = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `earlier-chat-${String(people)}`,
    userId,
    market: "in",
  });
  const group = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `earlier-group-${String(people)}`,
    userId,
    market: "in",
  });
  await database.insert(groupChats).values({
    channel: "telegram",
    providerConversationId: `earlier-group-${String(people)}`,
    ownerUserId: userId,
    ownerSubjectHash: "0".repeat(64),
    market: "in",
  });
  return { userId, chat, group };
}

/** Their message that carried a file, on record as intake stores one: our id for it. */
async function sent(conversationId: string, at: number) {
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId,
      channel: "telegram",
      direction: "in",
      body: "(no message, only the attachment)",
      status: "received",
      createdAt: new Date(at),
    })
    .returning({ id: conversationMessages.id });
  if (!row) throw new Error("no message");
  return String(row.id);
}

async function keep(
  store: Store,
  conversationId: string,
  text: string,
  format: OriginalFormat,
  at: number
) {
  const { kept } = await keepTheirOriginals(
    [{ index: 0, bytes: new TextEncoder().encode(text), format }],
    { conversationId, messageIds: [await sent(conversationId, at)] },
    store,
    ctl,
    at
  );
  const found = kept[0];
  if (!found) throw new Error("not kept");
  return found;
}

/** The file a job gets, where one is picked. */
async function find(
  who: { readonly userId: string },
  conversationId: string,
  store: Store,
  wanted: Parameters<typeof earlier.earlierFileOf>[1],
  now = start + 60_000
) {
  const picked = await earlier.earlierFileOf(
    { userId: who.userId, market: "in", conversationId, store, ctl, now },
    wanted
  );
  return picked !== undefined && "file" in picked ? picked.file : undefined;
}

describe("a file they sent earlier reaches the code job", () => {
  it("finds the PDF sent a few messages ago when the later ask attaches nothing", async () => {
    const store = memoryStore();
    const them = await person();
    const statement = await keep(
      store,
      them.chat,
      "card statement, October",
      pdf,
      start - 5 * 60_000
    );
    const found = await find(them, them.chat, store, { kind: "pdf" });
    if (!found) throw new Error("not found");
    expect(found.name).toBe(statement.name);
    expect(found.ref).toMatch(/^ws_[0-9a-f]{32}$/u);
    const line = lineText(earlier.earlierFileLine(found));
    expect(line).toContain(found.ref);
    expect(line).toContain("bring_file");
  });

  it("takes the newest of the kind named, and the kind named over a newer file of another kind", async () => {
    const store = memoryStore();
    const them = await person();
    const older = await keep(
      store,
      them.chat,
      "text statement",
      pdf,
      start - 3 * 3_600_000
    );
    const newer = await keep(
      store,
      them.chat,
      "scanned statement",
      pdf,
      start - 2 * 3_600_000
    );
    const picture = await keep(
      store,
      them.chat,
      "a receipt photo",
      photo,
      start - 3_600_000
    );
    const exported = await keep(
      store,
      them.chat,
      "date,amount\n1,2",
      sheet,
      start - 30 * 60_000
    );
    expect((await find(them, them.chat, store, { kind: "pdf" }))?.name).toBe(
      newer.name
    );
    expect((await find(them, them.chat, store, { kind: "image" }))?.name).toBe(
      picture.name
    );
    expect((await find(them, them.chat, store, { kind: "sheet" }))?.name).toBe(
      exported.name
    );
    // The kept name a turn's note gave wins over "newest", where it is one of this chat's files.
    expect(
      (
        await find(them, them.chat, store, {
          kind: "pdf",
          name: older.name.toUpperCase(),
        })
      )?.name
    ).toBe(older.name);
  });

  it("attaches nothing for a kept name that is no file of this chat, and says it is no longer here (SF8)", async () => {
    const store = memoryStore();
    const them = await person();
    const kept = await keep(
      store,
      them.chat,
      "this week's statement",
      pdf,
      start - 3_600_000
    );
    // A name past its days, or one forgotten: never the newest PDF in its place.
    const picked = await earlier.earlierFileOf(
      {
        userId: them.userId,
        market: "in",
        conversationId: them.chat,
        store,
        ctl,
        now: start + 60_000,
      },
      { kind: "pdf", name: "pdf-0000000000.pdf" }
    );
    expect(picked).toEqual({ gone: true });
    expect(lineText(earlier.earlierFileGoneLine())).toContain(
      "no file is attached"
    );
    expect(lineText(earlier.earlierFileGoneLine())).toContain(
      "none may stand in for it"
    );
    // With no name, the newest of the kind is still found.
    expect((await find(them, them.chat, store, { kind: "pdf" }))?.name).toBe(
      kept.name
    );
  });

  it("never picks a file whose message is gone, or one that names none (SF7)", async () => {
    const store = memoryStore();
    const them = await person();
    const kept = await keep(
      store,
      them.chat,
      "a statement",
      pdf,
      start - 60_000
    );
    expect((await find(them, them.chat, store, { kind: "pdf" }))?.name).toBe(
      kept.name
    );
    // Its message taken by some path that left the file: the file is not handed to a job.
    await database
      .delete(conversationMessages)
      .where(eq(conversationMessages.conversationId, them.chat));
    expect(await find(them, them.chat, store, { kind: "pdf" })).toBeUndefined();
    expect(
      await find(them, them.chat, store, { kind: "pdf", name: kept.name })
    ).toBeUndefined();
    // A file kept with no message named cannot be shown to be still theirs to use.
    await keepTheirOriginals(
      [
        {
          index: 0,
          bytes: new TextEncoder().encode("an older keep"),
          format: pdf,
        },
      ],
      { conversationId: them.chat },
      store,
      ctl,
      start - 30_000
    );
    expect(await find(them, them.chat, store, { kind: "pdf" })).toBeUndefined();
  });

  it("changes nothing where no file of theirs fits", async () => {
    const store = memoryStore();
    const them = await person();
    await keep(store, them.chat, "a photo", photo, start - 60_000);
    expect(await find(them, them.chat, store, { kind: "pdf" })).toBeUndefined();
  });

  it("never reaches a file past its days", async () => {
    const store = memoryStore();
    const them = await person();
    await keep(store, them.chat, "an old statement", pdf, start - 9 * day);
    expect(await find(them, them.chat, store, { kind: "pdf" })).toBeUndefined();
    // Nor one at its last minute plus one, read later than it was kept for.
    await keep(
      store,
      them.chat,
      "a statement from last week",
      pdf,
      start - 6 * day
    );
    expect(
      await find(them, them.chat, store, { kind: "pdf" }, start + 2 * day)
    ).toBeUndefined();
  });

  it("never reaches a file in another person's chat, a group's, or a chat that is not theirs", async () => {
    const store = memoryStore();
    const them = await person();
    const other = await person();
    await keep(
      store,
      other.chat,
      "someone else's statement",
      pdf,
      start - 60_000
    );
    await keep(store, them.group, "the group's statement", pdf, start - 60_000);
    // Their own chat holds nothing: another person's file never stands in for it.
    expect(await find(them, them.chat, store, { kind: "pdf" })).toBeUndefined();
    // Asked from the other person's conversation under their id: not their chat, so nothing.
    expect(
      await find(them, other.chat, store, { kind: "pdf" })
    ).toBeUndefined();
    // A group's file may be any member's: never brought in this way.
    expect(
      await find(them, them.group, store, { kind: "pdf" })
    ).toBeUndefined();
    // A conversation that does not exist finds nothing either.
    expect(
      await find(them, randomUUID(), store, { kind: "pdf" })
    ).toBeUndefined();
  });

  it("puts the file named on the job's record into the code agent's brief, whatever language the job is in", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    await keep(store, them.chat, "estado de cuenta", pdf, start - 10 * 60_000);
    const found = await find(them, them.chat, store, { kind: "pdf" });
    if (!found) throw new Error("not found");
    const taskId = randomUUID();
    await database.insert(backgroundTasks).values({
      id: taskId,
      conversationId: them.chat,
      userId: them.userId,
      market: "in",
      channel: "telegram",
      subjectHash: "0".repeat(64),
      rootId: taskId,
      kind: "code",
      label: "Hoja de cálculo del extracto",
      request: "pon todas las transacciones en una hoja",
      assignment: `Pon todas las transacciones del extracto en una hoja de cálculo.\n\n${lineText(earlier.earlierFileLine(found))}`,
      stepLimit: 8,
      deadlineAt: new Date(start + 3_600_000),
      budgetMicros: 450_000,
      traceId: "1".repeat(32),
    });
    const row = await readTask(database, taskId);
    if (!row) throw new Error("no task");
    const auth = taskWorkerAuth(row);
    // The relay wrote its own words and named no ref: the record still brings the file in.
    const brief = await workspaceBriefOf(
      { current: auth, initiator: null },
      "Haz la hoja de cálculo con todas las transacciones.",
      []
    );
    expect(brief).toContain(`- ${found.ref}: `);
    expect(brief).toContain(found.name);
  });

  // RPL34: at `internal` and `beta` the gate opens a market's store only to a subject it lists, and
  // the brief read with no subject, so on every replay it found none of their files and the code
  // agent answered "The CSV wasn't attached" with the CSV there.
  it("reads their files as the person whose job it is, as the market's gate opens its store", async () => {
    const store = memoryStore();
    const them = await person();
    const kept = await keep(
      store,
      them.chat,
      "bank export",
      pdf,
      start - 60_000
    );
    const subject = "3".repeat(64);
    // The store as the gate serves it: refused, as "chain.empty", to a read made as nobody.
    const asThem = async (read: Ctl) => {
      if (read.correlationHash !== subject) throw new Error("chain.empty");
    };
    world.store = {
      ...store,
      get: async (key: string, read: Ctl) => {
        await asThem(read);
        return store.get(key);
      },
      list: async (prefix: string, read: Ctl) => {
        await asThem(read);
        return store.list(prefix);
      },
    };
    const found = await find(them, them.chat, store, { kind: "pdf" });
    if (!found) throw new Error("not found");
    const taskId = randomUUID();
    await database.insert(backgroundTasks).values({
      id: taskId,
      conversationId: them.chat,
      userId: them.userId,
      market: "in",
      channel: "telegram",
      subjectHash: subject,
      rootId: taskId,
      ownMessageIds: [...(kept.messageIds ?? [])],
      kind: "code",
      label: "Business account review",
      request: "find duplicate payments in my bank export",
      // The relay's words name no ref.
      assignment: "Find duplicate payments in the attached bank export.",
      stepLimit: 8,
      deadlineAt: new Date(start + 3_600_000),
      budgetMicros: 450_000,
      traceId: "3".repeat(32),
    });
    const row = await readTask(database, taskId);
    if (!row) throw new Error("no task");
    const brief = await workspaceBriefOf(
      { current: taskWorkerAuth(row), initiator: null },
      "Find duplicate payments in the bank export.",
      []
    );
    expect(brief).toContain(`- ${found.ref}: `);
    expect(brief).toContain(found.name);
  });

  it("names the files of the job's own messages and of what it was told before them, never a file on neither (39's record, SXS2-P1-12)", async () => {
    const store = memoryStore();
    world.store = store;
    const them = await person();
    // A file from an hour before, on a message the job neither answers nor was told.
    const older = await keep(
      store,
      them.chat,
      "last quarter's invoice",
      pdf,
      start - 60 * 60_000
    );
    // 39's record, as `jobRecordOf` writes it (`asked-in-file.test.ts` starts the job): the
    // agreement on its own, answered, is what it was told; the PO and the question are its own.
    const [agreement, order] = await Promise.all(
      ["services agreement, Northwind", "purchase order 8832"].map((text, at) =>
        keep(store, them.chat, text, pdf, start - (2 - at) * 60_000)
      )
    );
    if (!agreement || !order) throw new Error("not kept");
    const question = await sent(them.chat, start);
    const taskId = randomUUID();
    await database.insert(backgroundTasks).values({
      id: taskId,
      conversationId: them.chat,
      userId: them.userId,
      market: "in",
      channel: "telegram",
      subjectHash: "0".repeat(64),
      rootId: taskId,
      ownMessageIds: [...(order.messageIds ?? []), question],
      contextMessageIds: [...(agreement.messageIds ?? [])],
      kind: "code",
      label: "What to pay and by when",
      request: "what do I pay, and by when?",
      // The relay's words name none of them.
      assignment:
        "Work out what they owe and by when from the agreement and the PO.",
      stepLimit: 8,
      deadlineAt: new Date(start + 3_600_000),
      budgetMicros: 450_000,
      traceId: "2".repeat(32),
    });
    const row = await readTask(database, taskId);
    if (!row) throw new Error("no task");
    const brief = await workspaceBriefOf(
      { current: taskWorkerAuth(row), initiator: null },
      "Work out what they owe and by when.",
      []
    );
    const { entries } = await readWorkspace({
      owner: { userId: them.userId, market: "in" },
      store,
      ctl,
    });
    const refOf = (folder: string) =>
      entries.find(
        (entry) => entry.place === "in" && entry.original.folder === folder
      )?.ref ?? "none";
    for (const paper of [agreement, order]) {
      expect(brief).toContain(`- ${refOf(paper.folder)}: `);
    }
    expect(brief).not.toContain(refOf(older.folder));
  });
});

describe("a job that worked from their words never calls them made up (SF2)", () => {
  const instructions = deployedBody("agent/code.instructions");

  it("keeps 'illustrative' for data the code agent made up itself, and reads copied rows as theirs", () => {
    expect(instructions).toContain(
      "Rows and figures the assignment copies from their file or their messages are theirs: never call them illustrative"
    );
    expect(instructions).toContain(
      "Those words are only for data you made up yourself to show a layout."
    );
  });

  it("says once, in plain words, that a file could not be brought in", () => {
    expect(instructions).toContain(
      "If it cannot be brought in, say so once in `could_not_check`, in plain words"
    );
  });

  it("says it couldn't look, never that the file is gone, when the listing fails (SFL2)", async () => {
    const store = memoryStore();
    const them = await person();
    await keep(
      store,
      them.chat,
      "this month's statement",
      pdf,
      start - 3_600_000
    );
    const broken = {
      ...store,
      list: () => Promise.reject(new Error("store unreachable")),
    };
    const input = {
      userId: them.userId,
      market: "in",
      conversationId: them.chat,
      store: broken,
      ctl,
      now: start + 60_000,
    };
    expect(
      await earlier.earlierFileOf(input, {
        kind: "pdf",
        name: "pdf-0000000000.pdf",
      })
    ).toEqual({ unsure: true });
    expect(await earlier.earlierFileOf(input, { kind: "pdf" })).toEqual({
      unsure: true,
    });
    expect(lineText(earlier.earlierFileUnsureLine())).toContain(
      "couldn't look"
    );
    expect(lineText(earlier.earlierFileUnsureLine())).toContain(
      "none may stand in for it"
    );
    // The not-found words give no reason they cannot know.
    expect(lineText(earlier.earlierFileGoneLine())).not.toMatch(
      /past its days|forget/u
    );
  });
});
