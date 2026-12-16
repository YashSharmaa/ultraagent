/**
 * A forget takes the files they sent with what it forgets (decisions SF6 and SF7): "forget this
 * conversation", "forget the last hour" and "forget X" with no code job about X each delete the
 * originals kept for code from what they forget, from the store itself, so a later "make a
 * spreadsheet of that statement" finds no file; a file sent before a forgotten stretch is still
 * found; and a code job run in the stretch takes its project's copies with it. The receipt says how
 * many of their files went, in plain words. The real forget on a real SQL engine (PGlite with the
 * tree's migrations) and the real local-fs bucket; made-up people and files only.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { localFsDefinition } from "@adapters/blob/local-fs/definition";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { keptForCodeNote } from "@core/media/originals";
import type { OriginalFormat } from "@core/media/originals";
import { documentContext } from "@core/media/notes";
import type { SentToCoordinator } from "@agent/lib/orchestration/their-files";
import type { RightsPerson } from "@agent/lib/rights/desk";
import { auditLegalHolds } from "@db/schema/audit";
import { conversationMessages } from "@db/schema/messaging";
import type { DeferredSend } from "@db/schema/messaging";
import { backgroundTasks, taskEvidence } from "@db/schema/tasks";
import { madeFiles } from "@db/schema/files";
import {
  codeRecipeRunFiles,
  codeRecipeRuns,
  codeRecipes,
} from "@db/schema/code-recipes";
import {
  finishRecipeRun,
  noteRecipeRunFile,
  recipeRunForgotten,
} from "@db/services/code-recipes";
import { inheritJobFiles } from "@db/services/compute-projects";
import { eq } from "drizzle-orm";
import {
  computeJobFiles,
  computeJobs,
  computeMachines,
  computeProjects,
  computeSnapshots,
} from "@db/schema/compute-projects";
import { groupChats } from "@db/schema/groups";
import {
  agentMailMessages,
  agentMailSent,
  filedItems,
} from "@db/schema/agent-mail";
import { actionCards } from "@db/schema/action-cards";
import { answerSubject } from "@core/agent-mail/own-message";
import { claimMailAnswer } from "@db/services/agent-mail";
import { fieldKeysOf, sealFieldWith } from "@db/sealing/cipher";
import {
  deferOutboundMessage,
  ensureConversation,
  provisionChannelIdentity,
  reserveOutboundMessage,
} from "@db/services/messaging";
import { ensureScope } from "@db/services/scope";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { freshDatabase } from "./fixtures";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  blob?: BlobPort;
  /** The machines the runner was told to destroy, by id. */
  destroyed: string[];
  /** Every point the forget counted, as the telemetry hub got it (`forget.rows`, SXR9). */
  points: {
    readonly name: string;
    readonly value: number;
    readonly labels: Readonly<Record<string, string>>;
  }[];
}
const state = vi.hoisted((): Hoisted => ({ destroyed: [], points: [] }));
function blob() {
  if (!state.blob) throw new Error("no store");
  return state.blob;
}
vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      metric: (
        name: string,
        value: number,
        labels: Readonly<Record<string, string>> = {}
      ) => {
        state.points.push({ name, value, labels });
      },
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    stackFor: () => ({
      get blob() {
        return blob();
      },
      get blobForDeletion() {
        return blob();
      },
      // The runner's own machines, as a forget finds and destroys one by its name.
      compute: {
        find: (name: string) => Promise.resolve({ id: `fake~${name}` }),
        destroy: (id: string) => {
          state.destroyed.push(id);
          return Promise.resolve();
        },
      },
    }),
  },
}));

/** What a door path told them, in its fixed words (the voice asks, FGT3). */
const told = vi.hoisted((): string[] => []);
vi.mock("@agent/lib/rights/desk", () => ({
  tellPerson: (_person: RightsPerson, _key: string, text: string) => {
    told.push(text);
    return Promise.resolve({ landed: true });
  },
}));

const { forgetWhatTheyAsked } = await import("@agent/lib/memory/forget");
const { answerVoiceAsk } = await import("@agent/lib/rights/voice");
const { memoryBackendFor } = await import("@agent/lib/memory-backend");
const {
  keepTheirOriginals,
  listOriginals,
  originalsPrefixOf,
  partKey,
  uploadFolder,
} = await import("@agent/lib/media/originals");
const { earlierFileOf } = await import("@agent/lib/compute/workspace/earlier");
const {
  forgetTheirFiles,
  jobsPrefixOf,
  projectPrefixOf,
  recordProjectSave,
  workspacePrefixesOf,
} = await import("@agent/lib/compute/snapshot");
const { noteHandedFilesInJobs } = await import("@agent/lib/compute/job-files");
const { recipeBringer } = await import("@agent/lib/compute/recipe-inputs");
const { recordTheirFiles, theirFilesIn } =
  await import("@agent/lib/orchestration/their-files");

const { client, database, migrated } = freshDatabase();
const folder = mkdtempSync(join(tmpdir(), "forget-their-files-"));
const ctl: Ctl = { market: "us", signal: AbortSignal.timeout(120_000) };
const minute = 60_000;
const pdf: OriginalFormat = {
  kind: "pdf",
  mediaType: "application/pdf",
  extension: "pdf",
};

beforeAll(async () => {
  await migrated();
  state.database = database;
  state.blob = localFsDefinition.create({
    env: { BLOB_LOCAL_DIR: join(folder, "store") },
    fetch: () => Promise.reject(new Error("no network")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
});
afterAll(async () => {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
});

let people = 0;
async function person() {
  people += 1;
  const externalId = String(77_000 + people);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `forget-files-${externalId}@channel.invalid`,
  });
  const userId = identity.userId;
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId,
    market: "us",
  });
  const scope = accessScopeForUser(`better-auth:${userId}`);
  await ensureScope(scope);
  return {
    userId,
    conversationId,
    externalId,
    workspaceId: scope.workspaceId,
  };
}
type Person = Awaited<ReturnType<typeof person>>;

const csv: OriginalFormat = {
  kind: "sheet",
  mediaType: "text/csv",
  extension: "csv",
};

/** Their message carrying a statement, on record as intake keeps it, and the file kept for code. */
async function sendStatement(
  who: Person,
  words: string,
  at: number,
  format: OriginalFormat = pdf,
  bytes: Uint8Array = new TextEncoder().encode(words)
) {
  const turnKey = `turn-${randomUUID()}`;
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId: who.conversationId,
      channel: "telegram",
      direction: "in",
      body: "(no message, only the attachment)",
      status: "received",
      claimKey: turnKey,
      createdAt: new Date(at),
    })
    .returning({ id: conversationMessages.id });
  if (!row) throw new Error("no message");
  const { kept } = await keepTheirOriginals(
    [
      {
        index: 0,
        bytes,
        format,
      },
    ],
    { conversationId: who.conversationId, messageIds: [String(row.id)] },
    blob(),
    ctl,
    at
  );
  const file = kept[0];
  if (!file) throw new Error("not kept");
  return file;
}

/**
 * What the coordinator was sent, send by send: each of their messages with its file framed as our
 * reader frames it and, where the file was kept, the "Kept for code" note our code writes beside it
 * (`keptForCodeNote`); `reply` puts a word of ours between two sends.
 */
function sentWith(
  sends: readonly (
    | {
        readonly text: string;
        readonly name?: string | undefined;
        readonly kept?:
          | { readonly name: string; readonly bytes: number }
          | undefined;
        readonly words?: string | undefined;
      }
    | "reply"
  )[]
): SentToCoordinator {
  return sends.map((send) =>
    send === "reply"
      ? { role: "assistant", content: "Got it." }
      : {
          role: "user",
          content: [
            { type: "text", text: send.words ?? "(only the attachment)" },
            ...(send.text === ""
              ? []
              : [
                  {
                    type: "text" as const,
                    text: documentContext({
                      kind: "pdf",
                      name: send.name,
                      text: send.text,
                      truncated: false,
                    }),
                  },
                ]),
            ...(send.kept === undefined
              ? []
              : [
                  {
                    type: "text" as const,
                    text:
                      keptForCodeNote([{ ...send.kept, kind: "pdf" }]) ?? "",
                  },
                ]),
          ],
        }
  );
}

/** "Make a spreadsheet of that statement": what a later code job would be handed. */
async function thatStatement(who: Person, name?: string) {
  const picked = await earlierFileOf(
    {
      userId: who.userId,
      market: "us",
      conversationId: who.conversationId,
      store: blob(),
      ctl,
    },
    name === undefined ? { kind: "pdf" } : { kind: "pdf", name }
  );
  return picked !== undefined && "file" in picked ? picked.file : undefined;
}

/** What the store still keeps for code in their chat, whatever any message says. */
async function stillKept(who: Person) {
  return (await listOriginals(who.conversationId, blob(), ctl)).map(
    ({ name }) => name
  );
}

function forget(
  who: Person,
  input: Pick<Parameters<typeof forgetWhatTheyAsked>[0], "about" | "scope">,
  /** The asking turn's key, where a line of theirs was taken up by it. */
  turnKey = `turn-${randomUUID()}`
) {
  return forgetWhatTheyAsked({
    key: `memory-doc-${who.externalId}`,
    auth: {
      current: messagingAuth({
        userId: who.userId,
        channel: "telegram",
        conversationId: who.conversationId,
        conversation: {
          channel: "telegram",
          conversationId: who.externalId,
        },
        market: "us",
        route: "tools",
        turnKey,
        inboundId: 1n,
        subjectHash: "a".repeat(32),
      }),
      initiator: null,
    },
    backend: memoryBackendFor(who.workspaceId),
    workspaceId: who.workspaceId,
    indexes: [],
    leaning: [],
    signal: AbortSignal.timeout(60_000),
    ...input,
  });
}

describe("a forget takes the files they sent with it (SF6)", () => {
  it("forget this conversation: the statement sent in it is gone from the store, and no job finds it", async () => {
    const them = await person();
    const statement = await sendStatement(
      them,
      "card statement, private",
      Date.now() - 10 * minute
    );
    expect((await thatStatement(them))?.name).toBe(statement.name);
    const forgotten = await forget(them, {
      about: [],
      scope: {
        kind: "this_conversation",
        from: new Date(Date.now() - 30 * minute),
        fromOnTheirClock: "half an hour ago",
      },
    });
    expect(await stillKept(them), "the file stayed in the store").toEqual([]);
    expect(await thatStatement(them)).toBeUndefined();
    expect(forgotten.receipt.theirFiles).toBe(1);
    expect(forgotten.receipt.incomplete).toEqual([]);
    expect(forgotten.next).toContain(
      "1 file(s) they sent here, kept for code work, went too"
    );
  });

  it("forget the last hour: a file from inside it goes, and one sent before it is still found", async () => {
    const them = await person();
    const before = await sendStatement(
      them,
      "September statement",
      Date.now() - 3 * 60 * minute
    );
    const inside = await sendStatement(
      them,
      "October statement",
      Date.now() - 20 * minute
    );
    const forgotten = await forget(them, {
      about: [],
      scope: {
        kind: "since",
        from: new Date(Date.now() - 60 * minute),
        fromOnTheirClock: "an hour ago",
      },
    });
    expect(await stillKept(them)).toEqual([before.name]);
    // The one asked for by name is no longer here, and nothing stands in for it.
    expect(
      await earlierFileOf(
        {
          userId: them.userId,
          market: "us",
          conversationId: them.conversationId,
          store: blob(),
          ctl,
        },
        { kind: "pdf", name: inside.name }
      )
    ).toEqual({ gone: true });
    // The file from before the stretch is still theirs to use.
    expect((await thatStatement(them))?.name).toBe(before.name);
    expect(forgotten.receipt.theirFiles).toBe(1);
  });

  it("forget a topic with no code job about it: their files go, since what is inside one cannot be searched", async () => {
    const them = await person();
    await sendStatement(
      them,
      "Westpac statement, October",
      Date.now() - 15 * minute
    );
    const forgotten = await forget(them, {
      about: ["Westpac"],
      scope: { kind: "it" },
    });
    // Its message said nothing of it and is still on record: the store itself had to let it go.
    expect(await stillKept(them)).toEqual([]);
    expect(await thatStatement(them)).toBeUndefined();
    expect(forgotten.receipt.theirFiles).toBe(1);
    expect(forgotten.next).toContain(
      "since what is inside a file cannot be searched for it"
    );
  });

  // RPL5 (the replay of 3 December, S08): "forget Meera" took a bank export that never named her,
  // and with it every code job's copies after it ("11 code-work files and four files you sent").
  // A file whose every word is its text is read: one proved not to name it stays, one that names
  // it goes, and one that cannot be read whole (a PDF: pictures of words) still goes, fail closed.
  it("forget a topic: a text file proved not to name it stays; one naming it, and one that cannot be read whole, go", async () => {
    const them = await person();
    const ledger = await sendStatement(
      them,
      "date,payee,amount\n2026-10-02,Figma,45.00\n2026-10-03,AWS,503.76\n",
      Date.now() - 20 * minute,
      csv
    );
    await sendStatement(
      them,
      "date,payee,amount\n2026-10-04,Fees paid to meera (accountant),1200.00\n",
      Date.now() - 18 * minute,
      csv
    );
    await sendStatement(them, "lease, signed", Date.now() - 15 * minute);
    const forgotten = await forget(them, {
      about: ["Meera"],
      scope: { kind: "it" },
    });
    expect(await stillKept(them)).toEqual([ledger.name]);
    expect(forgotten.receipt.theirFiles).toBe(2);
  });

  // The cold check's shapes: another text kind that names nothing stays, a name in other letters'
  // case still goes, and bytes that are not UTF-8 are no proof, so the file goes (fail closed).
  it("forget a topic: case, other text kinds and unreadable bytes", async () => {
    const them = await person();
    const notes = await sendStatement(
      them,
      "# Q3 notes\n- renew the Figma seat\n- move the AWS bill to the card\n",
      Date.now() - 20 * minute,
      { kind: "text", mediaType: "text/markdown", extension: "md" }
    );
    await sendStatement(
      them,
      '{"approver":"MEERA IYER","limit":5000}',
      Date.now() - 18 * minute,
      { kind: "text", mediaType: "application/json", extension: "json" }
    );
    await sendStatement(
      them,
      "not text",
      Date.now() - 16 * minute,
      csv,
      new Uint8Array([0x66, 0x6f, 0xff, 0xfe, 0x6f])
    );
    const forgotten = await forget(them, {
      about: ["Meera"],
      scope: { kind: "it" },
    });
    expect(await stillKept(them)).toEqual([notes.name]);
    expect(forgotten.receipt.theirFiles).toBe(2);
  });

  // SAF52 (the cold check of SAF4): a text file whose bytes could not be read counted as "not
  // proved without" and went, the delete-on-unread shape SAF5 took out for made files. A read that
  // failed holds the file and says the forget did not finish; bytes the store proved gone still go.
  it("forget a topic: a text file whose bytes cannot be read is held and named, never taken", async () => {
    const them = await person();
    const faulty = await sendStatement(
      them,
      // It names her: only the failed read keeps it, so the hold is the read's, not a proof.
      "date,payee,amount\n2026-10-02,Fees paid to Meera,45.00\n",
      Date.now() - 22 * minute,
      csv
    );
    const changed = await sendStatement(
      them,
      "date,payee,amount\n2026-10-03,AWS,503.76\n",
      Date.now() - 20 * minute,
      csv
    );
    const gone = await sendStatement(
      them,
      "date,payee,amount\n2026-10-04,Canva,12.00\n",
      Date.now() - 18 * minute,
      csv
    );
    // A store fault on one file's bytes, bytes that no longer match their manifest, and bytes the
    // store says are not there at all.
    await blob().put(
      `${changed.folder}/b`,
      new TextEncoder().encode("date,payee,amount\n"),
      {},
      ctl
    );
    await blob().delete(`${gone.folder}/b`, ctl);
    const store = blob();
    const get = store.get.bind(store);
    const spied = vi
      .spyOn(store, "get")
      .mockImplementation((key, context) =>
        key === `${faulty.folder}/b`
          ? Promise.reject(new Error("the store timed out"))
          : get(key, context)
      );
    try {
      const forgotten = await forget(them, {
        about: ["Meera"],
        scope: { kind: "it" },
      });
      expect((await stillKept(them)).toSorted()).toEqual(
        [faulty.name, changed.name].toSorted()
      );
      expect(forgotten.receipt.incomplete).toContain("their_files");
      expect(forgotten.receipt.theirFiles).toBe(1);
    } finally {
      spied.mockRestore();
    }
  });

  // SAF57 (the round's cold check): a manifest that could not be read says neither when a file came
  // nor its kind, so a topic's forget could not prove it without the topic and took it.
  it("forget a topic: a file whose manifest cannot be read is held and named, never taken", async () => {
    const them = await person();
    const unread = await sendStatement(
      them,
      "date,payee,amount\n2026-10-03,AWS,503.76\n",
      Date.now() - 20 * minute,
      csv
    );
    const naming = await sendStatement(
      them,
      "date,payee,amount\n2026-10-02,Fees paid to Meera,45.00\n",
      Date.now() - 18 * minute,
      csv
    );
    const store = blob();
    const get = store.get.bind(store);
    const spied = vi
      .spyOn(store, "get")
      .mockImplementation((key, context) =>
        key === `${unread.folder}/m`
          ? Promise.reject(new Error("the store timed out"))
          : get(key, context)
      );
    const forgotten = await forget(them, {
      about: ["Meera"],
      scope: { kind: "it" },
    }).finally(() => {
      spied.mockRestore();
    });
    expect(await stillKept(them)).toEqual([unread.name]);
    expect(forgotten.receipt.incomplete).toContain("their_files");
    expect(forgotten.receipt.theirFiles).toBe(1);
    expect(naming.name).not.toBe(unread.name);
  });

  it("a code job run in the forgotten stretch takes the project's copies with it", async () => {
    const them = await person();
    await sendStatement(them, "November statement", Date.now() - 10 * minute);
    const task = randomUUID();
    await database.insert(backgroundTasks).values({
      id: task,
      conversationId: them.conversationId,
      userId: them.userId,
      market: "us",
      channel: "telegram",
      subjectHash: "0".repeat(64),
      rootId: task,
      kind: "code",
      label: "Spreadsheet",
      request: "make a spreadsheet of that statement",
      assignment: "Put the transactions in a spreadsheet.",
      stepLimit: 8,
      deadlineAt: new Date(Date.now() + 60 * minute),
      budgetMicros: 450_000,
      traceId: "1".repeat(32),
    });
    await database
      .insert(computeJobs)
      .values({ taskId: task, conversationId: them.conversationId });
    const copy = `${projectPrefixOf(them.conversationId)}/copy-1`;
    await blob().put(copy, new Uint8Array([1, 2, 3]), {}, ctl);
    const forgotten = await forget(them, {
      about: [],
      scope: {
        kind: "this_conversation",
        from: new Date(Date.now() - 30 * minute),
        fromOnTheirClock: "half an hour ago",
      },
    });
    expect(
      await blob().list(projectPrefixOf(them.conversationId), ctl),
      "the project's copy made in the stretch stayed"
    ).toEqual([]);
    expect(forgotten.receipt.code?.files).toBeGreaterThan(0);
    expect(await stillKept(them)).toEqual([]);
  });
});

/** A chat of theirs on another channel, for what a forget of one chat must leave alone. */
async function anotherChat(who: Person) {
  const conversationId = await ensureConversation(database, {
    channel: "imessage",
    providerConversationId: `other-${who.externalId}`,
    userId: who.userId,
    market: "us",
  });
  return { ...who, conversationId };
}

/** A code job in a chat of theirs, started at a time, as `startJob` records one. */
async function codeJobIn(
  who: Person,
  conversationId: string,
  at: number,
  request = "make a spreadsheet"
) {
  const task = randomUUID();
  await database.insert(backgroundTasks).values({
    id: task,
    conversationId,
    userId: who.userId,
    market: "us",
    channel: "telegram",
    subjectHash: "0".repeat(64),
    rootId: task,
    kind: "code",
    label: "Spreadsheet",
    request,
    assignment: "Put the transactions in a spreadsheet.",
    stepLimit: 8,
    deadlineAt: new Date(Date.now() + 60 * minute),
    budgetMicros: 450_000,
    traceId: "1".repeat(32),
  });
  await database
    .insert(computeJobs)
    .values({ taskId: task, conversationId, startedAt: new Date(at) });
}

/** Every object still in a chat's originals, by key, whatever its manifest says. */
async function originalObjects(conversationId: string) {
  return (await blob().list(originalsPrefixOf(conversationId), ctl)).map(
    ({ key }) => key
  );
}

describe("a forget reaches its span, and nothing outside it (SF10)", () => {
  it("forget the last hour with a code job in it: a file sent before it stays, and only the project's copies go with the one inside", async () => {
    const them = await person();
    const before = await sendStatement(
      them,
      "September statement",
      Date.now() - 3 * 60 * minute
    );
    await sendStatement(them, "October statement", Date.now() - 20 * minute);
    await codeJobIn(them, them.conversationId, Date.now() - 5 * minute);
    const copy = `${projectPrefixOf(them.conversationId)}/copy-1`;
    await blob().put(copy, new Uint8Array([1, 2, 3]), {}, ctl);
    const forgotten = await forget(them, {
      about: [],
      scope: {
        kind: "since",
        from: new Date(Date.now() - 60 * minute),
        fromOnTheirClock: "an hour ago",
      },
    });
    expect(
      await stillKept(them),
      "a file sent before the stretch went with the job's copies"
    ).toEqual([before.name]);
    expect(
      await blob().list(projectPrefixOf(them.conversationId), ctl)
    ).toEqual([]);
    // Their file counted once, as theirs; the project's one copy counted as a copy.
    expect(forgotten.receipt.theirFiles).toBe(1);
    expect(forgotten.receipt.code).toEqual({
      projects: 0,
      machines: 0,
      files: 1,
    });
    expect(forgotten.next).toContain(
      "1 file(s) they sent here, kept for code work, went too"
    );
    expect(forgotten.next).toContain(
      "what went from their code work from then"
    );
  });

  it("forget this conversation in chat A: chat B's older file stays, though a job in B brought A's in", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    const inB = await sendStatement(
      chatB,
      "B statement from yesterday",
      Date.now() - 24 * 60 * minute
    );
    const inA = await sendStatement(
      them,
      "A statement",
      Date.now() - 10 * minute
    );
    // The job in B brought A's file into their shared project (SF19's record, not a guess by time).
    const jobInB = await codeJobRun(them, chatB.conversationId, {
      startedAt: Date.now() - minute,
      endedAt: Date.now() - minute / 2,
      status: "done",
      recorded: true,
    });
    await brought(jobInB, inA, them.conversationId, Date.now() - minute);
    const copy = await savedCopy(
      await projectFor(chatB.conversationId),
      jobInB,
      Date.now() - minute / 2,
      true
    );
    const forgotten = await forget(them, {
      about: [],
      scope: {
        kind: "this_conversation",
        from: new Date(Date.now() - 30 * minute),
        fromOnTheirClock: "half an hour ago",
      },
    });
    expect(
      await stillKept(chatB),
      "another chat's file, from before the stretch, was deleted"
    ).toEqual([inB.name]);
    expect(await stillKept(them)).toEqual([]);
    // The job in B that brought A's file in copied it into their shared project: its copy goes.
    expect(await inStore(copy.key)).toBe(false);
    expect(forgotten.receipt.theirFiles).toBe(1);
    expect(forgotten.receipt.theirFilesFrom).toBe("this_chat");
    expect(forgotten.next).toContain("1 file(s) they sent here");
  });

  it("an undated file goes alone: a dated one from before the stretch stays, though a job ran before it", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    const before = await sendStatement(
      them,
      "August statement",
      Date.now() - 3 * 60 * minute
    );
    const olderInB = await sendStatement(
      chatB,
      "B statement",
      Date.now() - 5 * 60 * minute
    );
    // A link's upload still arriving: its part is stored, and no manifest says when it came.
    const undated = uploadFolder(them.conversationId);
    await blob().put(partKey(undated, 0), new Uint8Array([7, 7]), {}, ctl);
    await codeJobIn(them, them.conversationId, Date.now() - 2 * 60 * minute);
    const forgotten = await forget(them, {
      about: [],
      scope: {
        kind: "since",
        from: new Date(Date.now() - 60 * minute),
        fromOnTheirClock: "an hour ago",
      },
    });
    const left = await originalObjects(them.conversationId);
    expect(
      left.filter((key) => key.startsWith(undated)),
      "a file nothing could place outlived the forget"
    ).toEqual([]);
    expect(
      await stillKept(them),
      "an undated file took the dated ones from before the stretch with it"
    ).toEqual([before.name]);
    expect(await stillKept(chatB)).toEqual([olderInB.name]);
    expect(forgotten.receipt.theirFiles).toBe(1);
  });

  it("says how many of their files went and where: across their chats for a stretch of every chat", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    await sendStatement(them, "A statement", Date.now() - 20 * minute);
    await sendStatement(chatB, "B statement", Date.now() - 10 * minute);
    const forgotten = await forget(them, {
      about: [],
      scope: {
        kind: "since",
        from: new Date(Date.now() - 60 * minute),
        fromOnTheirClock: "an hour ago",
      },
    });
    expect(await stillKept(them)).toEqual([]);
    expect(await stillKept(chatB)).toEqual([]);
    expect(forgotten.receipt.theirFiles).toBe(2);
    expect(forgotten.receipt.theirFilesFrom).toBe("their_chats");
    expect(forgotten.next).toContain(
      "2 file(s) they sent across their chats, kept for code work, went too"
    );
    expect(forgotten.next).not.toContain("they sent here");
  });

  it("a topic with a code job about it counts every file of theirs that went as theirs, never as the project's", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    await sendStatement(them, "Westpac statement, A", Date.now() - 20 * minute);
    await sendStatement(
      chatB,
      "Westpac statement, B",
      Date.now() - 10 * minute
    );
    await codeJobIn(
      them,
      chatB.conversationId,
      Date.now() - 5 * minute,
      "tabulate the Westpac statement"
    );
    const copy = `${projectPrefixOf(chatB.conversationId)}/copy-1`;
    await blob().put(copy, new Uint8Array([8, 9]), {}, ctl);
    const forgotten = await forget(them, {
      about: ["Westpac"],
      scope: { kind: "it" },
    });
    expect(await stillKept(them)).toEqual([]);
    expect(await stillKept(chatB)).toEqual([]);
    expect(forgotten.receipt.theirFiles).toBe(2);
    expect(forgotten.receipt.theirFilesFrom).toBe("their_chats");
    expect(forgotten.receipt.code?.files).toBe(1);
    expect(forgotten.next).toContain(
      "2 file(s) they sent across their chats, kept for code work, went too"
    );
  });

  // SAF4 (the first pass's high of 3 December): RPL5's proof was not applied on the workspace's
  // own delete, so in a chat whose code job named the topic every file went, text ones included.
  it("a topic with a code job about it keeps a text file proved not to name it, in that job's chat too", async () => {
    const them = await person();
    const ledger = await sendStatement(
      them,
      "date,payee,amount\n2026-10-02,Figma,45.00\n",
      Date.now() - 20 * minute,
      csv
    );
    await sendStatement(
      them,
      "date,payee,amount\n2026-10-04,Westpac fee,12.00\n",
      Date.now() - 18 * minute,
      csv
    );
    await codeJobIn(
      them,
      them.conversationId,
      Date.now() - 5 * minute,
      "tabulate the Westpac statement"
    );
    await forget(them, { about: ["Westpac"], scope: { kind: "it" } });
    expect(
      await stillKept(them),
      "a file that never named the topic went with the workspace"
    ).toEqual([ledger.name]);
  });

  it("erasure's list still holds the originals with the copies, and a stretch's forget never reads it", () => {
    const conversationId = randomUUID();
    expect(workspacePrefixesOf(conversationId)).toEqual([
      projectPrefixOf(conversationId),
      originalsPrefixOf(conversationId),
      expect.stringMatching(/^jobs\//u),
    ]);
  });
});

/** A code job's run in a chat of theirs: when it started, when it ended if it has, and its task's state. */
async function codeJobRun(
  who: Person,
  conversationId: string,
  run: {
    readonly startedAt: number;
    readonly endedAt?: number | undefined;
    readonly status: "running" | "done";
    readonly request?: string | undefined;
    /** A job this code started, which records every file its machine receives (SF19). */
    readonly recorded?: boolean | undefined;
    /** Its first try's end on its row, while its task runs on in a retry. */
    readonly rowEndedAt?: number | undefined;
  }
) {
  const task = randomUUID();
  await database.insert(backgroundTasks).values({
    id: task,
    conversationId,
    userId: who.userId,
    market: "us",
    channel: "telegram",
    subjectHash: "0".repeat(64),
    rootId: task,
    kind: "code",
    label: "Spreadsheet",
    request: run.request ?? "make a spreadsheet",
    assignment: "Put the transactions in a spreadsheet.",
    stepLimit: 8,
    deadlineAt: new Date(Date.now() + 60 * minute),
    budgetMicros: 450_000,
    traceId: "1".repeat(32),
    status: run.status,
    createdAt: new Date(run.startedAt),
    startedAt: new Date(run.startedAt),
    finishedAt: run.endedAt === undefined ? undefined : new Date(run.endedAt),
  });
  const rowEnd = run.rowEndedAt ?? run.endedAt;
  await database.insert(computeJobs).values({
    taskId: task,
    conversationId,
    startedAt: new Date(run.startedAt),
    endedAt: rowEnd === undefined ? undefined : new Date(rowEnd),
    filesRecorded: run.recorded === true,
  });
  return task;
}

/** A sealed copy a job left in a chat's project, by its key. */
async function copyIn(conversationId: string, name = "copy-1") {
  const key = `${projectPrefixOf(conversationId)}/${name}`;
  await blob().put(key, new Uint8Array([1, 2, 3]), {}, ctl);
  return key;
}

async function copiesOf(conversationId: string) {
  return (await blob().list(projectPrefixOf(conversationId), ctl)).map(
    ({ key }) => key
  );
}

/** A group chat of theirs, as the door keeps one: the conversation is the owner's. */
async function aGroupOf(who: Person) {
  const providerConversationId = `group-${who.externalId}`;
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId,
    userId: who.userId,
    market: "us",
  });
  await database.insert(groupChats).values({
    channel: "telegram",
    providerConversationId,
    ownerUserId: who.userId,
    ownerSubjectHash: "a".repeat(32),
    market: "us",
  });
  return { ...who, conversationId };
}

const lastHour = {
  kind: "since",
  from: new Date(Date.now() - 60 * minute),
  fromOnTheirClock: "an hour ago",
} as const;

const lastHalfHourHere = {
  kind: "this_conversation",
  from: new Date(Date.now() - 30 * minute),
  fromOnTheirClock: "half an hour ago",
} as const;

type Kept = Awaited<ReturnType<typeof sendStatement>>;

/** The record's row: this job's machine received this kept file then, as `bring_file` writes it. */
async function brought(
  task: string,
  file: Kept,
  conversationId: string,
  at: number,
  way: "brought" | "started" = "brought"
) {
  await database.insert(computeJobFiles).values({
    taskId: task,
    rootId: task,
    conversationId,
    folder: file.folder,
    way,
    receivedAt: new Date(at),
  });
}

/** A project for a chat, as `openProject` keeps one, with no key to open (none is opened here). */
async function projectFor(conversationId: string) {
  const [row] = await database
    .insert(computeProjects)
    .values({
      ref: randomUUID().replaceAll("-", ""),
      conversationId,
      market: "us",
      recipient: "age1test",
    })
    .returning({ id: computeProjects.id });
  if (!row) throw new Error("no project");
  return row.id;
}

let generation = 0;
/** A sealed copy a job saved, on its row and in the bucket, made the project's newest if asked. */
async function savedCopy(
  projectId: string,
  task: string,
  at: number,
  newest = false
) {
  generation += 1;
  const key = `sealed/${randomUUID()}`;
  await blob().put(key, new Uint8Array([9, 9, 9]), {}, ctl);
  const [row] = await database
    .insert(computeSnapshots)
    .values({
      projectId,
      generation,
      parent: generation - 1,
      objectKey: key,
      bytes: 3,
      taskId: task,
      createdAt: new Date(at),
      refreshedAt: new Date(at),
    })
    .returning({ id: computeSnapshots.id });
  if (!row) throw new Error("no copy");
  if (newest) {
    await database
      .update(computeProjects)
      .set({ headSnapshotId: row.id, generation })
      .where(eq(computeProjects.id, projectId));
  }
  return { id: row.id, key, generation };
}

async function inStore(key: string) {
  return (await blob().get(key, ctl)) !== undefined;
}

async function machineOf(task: string, conversationId: string) {
  const name = randomUUID().replaceAll("-", "");
  await database.insert(computeMachines).values({
    name,
    adapter: "fake",
    market: "us",
    conversationId,
    taskId: task,
    deadlineAt: new Date(Date.now() + 60 * minute),
  });
  return name;
}

async function statusOf(task: string) {
  const [row] = await database
    .select({
      status: backgroundTasks.status,
      stopReason: backgroundTasks.stopReason,
    })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, task));
  return row;
}

async function evidenceOf(task: string) {
  return (
    await database
      .select({ id: taskEvidence.id })
      .from(taskEvidence)
      .where(eq(taskEvidence.taskId, task))
  )
    .map(({ id }) => id)
    .toSorted();
}

const stoppedWords =
  "stopped because it was using a file they asked you to forget";

describe("a forget reaches exactly the jobs the record links to a file that went (SF19 to SF23)", () => {
  it("a job that brought the file in, on its second try in another chat: stopped, its machine destroyed, its copies from then, its records and its evidence line gone; its copy from before stays", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    // Its first try ended 90 minutes ago on its row; its task runs on in the retry (cold check HIGH).
    const task = await codeJobRun(them, chatB.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      rowEndedAt: Date.now() - 90 * minute,
      status: "running",
      recorded: true,
    });
    const machine = await machineOf(task, chatB.conversationId);
    const project = await projectFor(chatB.conversationId);
    const before = await savedCopy(project, task, Date.now() - 100 * minute);
    const file = await sendStatement(
      them,
      "October statement",
      Date.now() - 20 * minute
    );
    await brought(task, file, them.conversationId, Date.now() - 15 * minute);
    const after = await savedCopy(
      project,
      task,
      Date.now() - 10 * minute,
      true
    );
    const recordKey = `${jobsPrefixOf(chatB.conversationId)}/r-${"a".repeat(32)}`;
    const otherRecord = `${jobsPrefixOf(chatB.conversationId)}/r-${"b".repeat(32)}`;
    await blob().put(
      recordKey,
      new TextEncoder().encode(JSON.stringify({ v: 1, taskId: task })),
      {},
      ctl
    );
    await blob().put(
      otherRecord,
      new TextEncoder().encode(JSON.stringify({ v: 1, taskId: randomUUID() })),
      {},
      ctl
    );
    await database.insert(taskEvidence).values([
      {
        taskId: task,
        id: "brought-it",
        kind: "file_readback",
        source: "bring_file",
        text: `Brought in their file ${file.name} (a PDF, 1 KB) exactly as they sent it in the chat: sha256 ${file.sha256}.`,
      },
      {
        taskId: task,
        id: "printed",
        kind: "file_readback",
        source: "run_code",
        text: "Printed 12 rows.",
      },
    ]);
    const forgotten = await forget(them, {
      about: [],
      scope: lastHalfHourHere,
    });
    expect(await stillKept(them)).toEqual([]);
    expect(
      await statusOf(task),
      "a retried job that brought the file in ran on"
    ).toEqual({ status: "cancelled", stopReason: "erased" });
    expect(state.destroyed).toContain(`fake~${machine}`);
    expect(await inStore(after.key), "its copy holding the file stayed").toBe(
      false
    );
    expect(
      await inStore(before.key),
      "its copy from before the file came went"
    ).toBe(true);
    const [left] = await database
      .select({ head: computeProjects.headSnapshotId })
      .from(computeProjects)
      .where(eq(computeProjects.id, project));
    expect(
      left?.head,
      "the project's newest still pointed at a copy that went"
    ).toBe(before.id);
    expect(await inStore(recordKey), "its long job's record stayed").toBe(
      false
    );
    expect(await inStore(otherRecord)).toBe(true);
    // Every line of a linked job goes, the ones that never name the file too (SF24 supersedes
    // SF20's lines by name): "Printed 12 rows" may be the file's rows.
    expect(
      await evidenceOf(task),
      "an evidence line of a job that held the file stayed"
    ).toEqual([]);
    const rows = await database
      .select({ taskId: computeJobFiles.taskId })
      .from(computeJobFiles)
      .where(eq(computeJobFiles.folder, file.folder));
    expect(rows).toEqual([]);
    expect(forgotten.receipt.stoppedForFiles).toBe(1);
    expect(forgotten.next.split(stoppedWords)).toHaveLength(2);
    expect(forgotten.receipt.incomplete).toEqual([]);
  });

  it("a job running in another chat that never brought it in is untouched: not stopped, its machine and copies kept, and nothing said of it", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    const recorded = await codeJobRun(them, chatB.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      status: "running",
      recorded: true,
    });
    const recordedMachine = await machineOf(recorded, chatB.conversationId);
    const project = await projectFor(chatB.conversationId);
    const copy = await savedCopy(
      project,
      recorded,
      Date.now() - 5 * minute,
      true
    );
    // And one from before the record, in that other chat: nothing proves it read the file.
    const unrecorded = await codeJobRun(them, chatB.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      status: "running",
    });
    const unrecordedMachine = await machineOf(unrecorded, chatB.conversationId);
    const gdpWork = await copyIn(chatB.conversationId, "gdp-work");
    await sendStatement(them, "A statement", Date.now() - 10 * minute);
    const forgotten = await forget(them, {
      about: [],
      scope: lastHalfHourHere,
    });
    expect(await stillKept(them)).toEqual([]);
    expect((await statusOf(recorded))?.status).toBe("running");
    expect((await statusOf(unrecorded))?.status).toBe("running");
    expect(state.destroyed).not.toContain(`fake~${recordedMachine}`);
    expect(state.destroyed).not.toContain(`fake~${unrecordedMachine}`);
    expect(await inStore(copy.key)).toBe(true);
    expect(await copiesOf(chatB.conversationId)).toEqual([gdpWork]);
    expect(forgotten.receipt.stoppedForFiles).toBe(0);
    expect(forgotten.next).not.toContain(stoppedWords);
  });

  it("a topic's forget says a job stopped for one of the files that went, never for a file they asked to forget (FGT15)", async () => {
    const them = await person();
    const task = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 30 * minute,
      status: "running",
      recorded: true,
    });
    const file = await sendStatement(
      them,
      "The October statement",
      Date.now() - 20 * minute
    );
    await brought(task, file, them.conversationId, Date.now() - 15 * minute);
    // About something else altogether: their file goes only since what is inside it cannot be
    // searched, and the job using it stops with it.
    const forgotten = await forget(them, {
      about: ["pizza"],
      scope: { kind: "it" },
    });
    expect(await stillKept(them)).toEqual([]);
    expect((await statusOf(task))?.status).toBe("cancelled");
    expect(forgotten.receipt.stoppedForFiles).toBe(1);
    expect(forgotten.next).not.toContain(stoppedWords);
    expect(
      forgotten.next.split(
        "stopped because it was using one of the files that went"
      )
    ).toHaveLength(2);
  });

  it("a topic's forget under a legal hold says a job stopped for one of the files they sent, which stay (FGT15)", async () => {
    const them = await person();
    const task = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 30 * minute,
      status: "running",
      recorded: true,
    });
    const file = await sendStatement(
      them,
      "The October statement",
      Date.now() - 20 * minute
    );
    await brought(task, file, them.conversationId, Date.now() - 15 * minute);
    const [hold] = await database
      .insert(auditLegalHolds)
      .values({ reasonCode: "litigation" })
      .returning({ id: auditLegalHolds.id });
    try {
      const forgotten = await forget(them, {
        about: ["pizza"],
        scope: { kind: "it" },
      });
      // The hold keeps the file, and the job using it still stops (SF20).
      expect(await stillKept(them)).toEqual([file.name]);
      expect((await statusOf(task))?.status).toBe("cancelled");
      expect(forgotten.receipt.stoppedForFiles).toBe(1);
      expect(forgotten.next).not.toContain(stoppedWords);
      expect(forgotten.next).not.toContain("one of the files that went");
      expect(
        forgotten.next.split(
          "stopped because it was using one of the files they sent"
        )
      ).toHaveLength(2);
    } finally {
      if (hold) {
        await database
          .delete(auditLegalHolds)
          .where(eq(auditLegalHolds.id, hold.id));
      }
    }
  });

  it("a group's file is the owner's own: a forget of every chat and a topic both take it, and the group job that brought it stops", async () => {
    const them = await person();
    const group = await aGroupOf(them);
    await sendStatement(them, "their own statement", Date.now() - 20 * minute);
    const inGroup = await sendStatement(
      group,
      "the invoice they sent the group",
      Date.now() - 10 * minute
    );
    const groupJob = await codeJobRun(them, group.conversationId, {
      startedAt: Date.now() - 8 * minute,
      status: "running",
      recorded: true,
    });
    await brought(
      groupJob,
      inGroup,
      group.conversationId,
      Date.now() - 7 * minute
    );
    const forgotten = await forget(them, { about: [], scope: lastHour });
    expect(await stillKept(them)).toEqual([]);
    expect(
      await stillKept(group),
      "their own file in their group outlived a forget of every chat"
    ).toEqual([]);
    expect(forgotten.receipt.theirFiles).toBe(2);
    expect(forgotten.receipt.theirFilesFrom).toBe("their_chats");
    expect((await statusOf(groupJob))?.status).toBe("cancelled");
    expect(forgotten.next).not.toContain("stayed");
    expect(forgotten.next).not.toContain("not theirs alone");
    // A topic the same.
    const topic = await person();
    const topicGroup = await aGroupOf(topic);
    await sendStatement(
      topicGroup,
      "Westpac invoice they sent the group",
      Date.now() - 10 * minute
    );
    const aboutIt = await forget(topic, {
      about: ["Westpac"],
      scope: { kind: "it" },
    });
    expect(await stillKept(topicGroup)).toEqual([]);
    expect(aboutIt.receipt.theirFiles).toBe(1);
  });

  it("a job from before the record: this chat's copies go, fail closed, and it is never stopped nor its machine ended; another chat's stay", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    const here = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      // Its row says its first try ended before the file came; its task is open in a retry.
      rowEndedAt: Date.now() - 90 * minute,
      status: "running",
    });
    const machine = await machineOf(here, them.conversationId);
    await copyIn(them.conversationId, "older-work");
    await codeJobRun(them, chatB.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      endedAt: Date.now() - 2 * minute,
      status: "done",
    });
    const inB = await copyIn(chatB.conversationId, "b-work");
    await sendStatement(them, "A statement", Date.now() - 10 * minute);
    const forgotten = await forget(them, {
      about: [],
      scope: lastHalfHourHere,
    });
    expect(
      await copiesOf(them.conversationId),
      "a job from before the record, open when the file came, kept its chat's copies"
    ).toEqual([]);
    expect((await statusOf(here))?.status).toBe("running");
    expect(state.destroyed).not.toContain(`fake~${machine}`);
    expect(
      await copiesOf(chatB.conversationId),
      "another chat's job from before the record lost its copies on a guess"
    ).toEqual([inB]);
    expect(forgotten.receipt.stoppedForFiles).toBe(0);
  });

  it("a file kept before the span stays, and the job that brought only it runs on with its copy", async () => {
    const them = await person();
    const old = await sendStatement(
      them,
      "September statement",
      Date.now() - 3 * 60 * minute
    );
    await sendStatement(them, "October statement", Date.now() - 20 * minute);
    const task = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      status: "running",
      recorded: true,
    });
    await brought(task, old, them.conversationId, Date.now() - 110 * minute);
    const project = await projectFor(them.conversationId);
    const copy = await savedCopy(
      project,
      task,
      Date.now() - 100 * minute,
      true
    );
    const forgotten = await forget(them, { about: [], scope: lastHour });
    expect(await stillKept(them)).toEqual([old.name]);
    expect((await statusOf(task))?.status).toBe("running");
    expect(await inStore(copy.key)).toBe(true);
    expect(forgotten.receipt.stoppedForFiles).toBe(0);
  });

  it("a job that started from a copy saved after another job held the file holds it too; one from a copy saved before does not", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    const file = await sendStatement(
      them,
      "A statement",
      Date.now() - 25 * minute
    );
    const first = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      endedAt: Date.now() - 5 * minute,
      status: "done",
      recorded: true,
    });
    const project = await projectFor(them.conversationId);
    const clean = await savedCopy(project, first, Date.now() - 60 * minute);
    await brought(first, file, them.conversationId, Date.now() - 22 * minute);
    const holding = await savedCopy(
      project,
      first,
      Date.now() - 20 * minute,
      true
    );
    const fromHolding = await codeJobRun(them, chatB.conversationId, {
      startedAt: Date.now() - 15 * minute,
      status: "running",
      recorded: true,
    });
    await inheritJobFiles(database, {
      taskId: fromHolding,
      fromTaskId: first,
      savedAt: new Date(Date.now() - 20 * minute),
      at: Date.now() - 15 * minute,
    });
    const fromClean = await codeJobRun(them, chatB.conversationId, {
      startedAt: Date.now() - 50 * minute,
      status: "running",
      recorded: true,
    });
    await inheritJobFiles(database, {
      taskId: fromClean,
      fromTaskId: first,
      savedAt: new Date(Date.now() - 60 * minute),
      at: Date.now() - 50 * minute,
    });
    await forget(them, { about: [], scope: lastHalfHourHere });
    expect((await statusOf(fromHolding))?.status).toBe("cancelled");
    expect((await statusOf(fromClean))?.status).toBe("running");
    expect(await inStore(holding.key)).toBe(false);
    expect(await inStore(clean.key)).toBe(true);
  });

  it("a job given the file's words at its start is linked to that burst's file alone, and loses that evidence when it goes", async () => {
    const them = await person();
    const earlier = await sendStatement(
      them,
      "an older invoice",
      Date.now() - 3 * 60 * minute
    );
    const turnKey = `turn-${randomUUID()}`;
    const [message] = await database
      .insert(conversationMessages)
      .values({
        conversationId: them.conversationId,
        channel: "telegram",
        direction: "in",
        body: "(no message, only the attachment)",
        status: "received",
        claimKey: turnKey,
      })
      .returning({ id: conversationMessages.id });
    if (!message) throw new Error("no message");
    const { kept } = await keepTheirOriginals(
      [
        {
          index: 0,
          bytes: new TextEncoder().encode("this turn's lease"),
          format: pdf,
        },
      ],
      { conversationId: them.conversationId, messageIds: [String(message.id)] },
      blob(),
      ctl
    );
    const task = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now(),
      status: "running",
      recorded: true,
    });
    // The coordinator's messages: this turn's file, framed, with the note our code wrote beside it.
    const handed = theirFilesIn(
      sentWith([{ text: "this turn's lease", kept: kept[0] }])
    );
    expect(
      await noteHandedFilesInJobs({
        jobs: [{ taskId: task, rootId: task }],
        conversationId: them.conversationId,
        files: handed,
        reach: { stack: { blob: blob() }, ctl: () => ctl },
      })
    ).toHaveLength(1);
    const linked = await database
      .select({ folder: computeJobFiles.folder, way: computeJobFiles.way })
      .from(computeJobFiles)
      .where(eq(computeJobFiles.taskId, task));
    expect(linked).toEqual([{ folder: kept[0]?.folder, way: "started" }]);
    await database.insert(taskEvidence).values({
      taskId: task,
      id: "their-lease",
      kind: "their_file",
      source: "their_files",
      text: "Their file, as they sent it and our reader read it into words:\nthis turn's lease",
    });
    // A file kept before it goes alone: the job never had it.
    await forget(them, {
      about: [],
      scope: {
        kind: "this_conversation",
        from: new Date(Date.now() - 4 * 60 * minute),
        fromOnTheirClock: "four hours ago",
      },
    });
    expect(await stillKept(them)).toEqual([]);
    expect((await statusOf(task))?.status).toBe("cancelled");
    expect(await evidenceOf(task)).toEqual([]);
    expect(earlier.folder).not.toBe(kept[0]?.folder);
  });

  it("incognito's end is unchanged in reach: a job started before the window runs on with its copies; one started in it takes its chat's workspace whole", async () => {
    const before = await person();
    const preWindow = await codeJobRun(before, before.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      status: "running",
    });
    const preMachine = await machineOf(preWindow, before.conversationId);
    const kept = await copyIn(before.conversationId, "pre-window-work");
    const stopped: string[][] = [];
    const stopJobs = (roots: readonly string[]) => {
      stopped.push([...roots]);
      return Promise.resolve(roots.length);
    };
    await forgetTheirFiles({
      conversationIds: [before.conversationId],
      since: new Date(Date.now() - 10 * minute),
      held: false,
      market: "us",
      stopJobs,
    });
    expect(stopped).toEqual([]);
    expect((await statusOf(preWindow))?.status).toBe("running");
    expect(state.destroyed).not.toContain(`fake~${preMachine}`);
    expect(await copiesOf(before.conversationId)).toEqual([kept]);
    const inWindow = await person();
    const windowJob = await codeJobRun(inWindow, inWindow.conversationId, {
      startedAt: Date.now() - 5 * minute,
      status: "done",
      endedAt: Date.now() - 2 * minute,
    });
    const windowMachine = await machineOf(windowJob, inWindow.conversationId);
    await copyIn(inWindow.conversationId, "window-work");
    const gone = await forgetTheirFiles({
      conversationIds: [inWindow.conversationId],
      since: new Date(Date.now() - 10 * minute),
      held: false,
      market: "us",
      stopJobs,
    });
    expect(await copiesOf(inWindow.conversationId)).toEqual([]);
    expect(state.destroyed).toContain(`fake~${windowMachine}`);
    expect(gone.stoppedJobs).toBe(0);
  });

  it("a job that ended before the file came keeps its copies", async () => {
    const them = await person();
    await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 3 * 60 * minute,
      endedAt: Date.now() - 2 * 60 * minute,
      status: "done",
    });
    const kept = await copyIn(them.conversationId, "copy-before-file");
    await sendStatement(them, "A statement", Date.now() - 10 * minute);
    const forgotten = await forget(them, {
      about: [],
      scope: lastHalfHourHere,
    });
    expect(await stillKept(them)).toEqual([]);
    expect(
      await copiesOf(them.conversationId),
      "a job that was over before the file came lost its copies"
    ).toEqual([kept]);
    expect(forgotten.receipt.stoppedForFiles).toBe(0);
  });

  it("a folder with no manifest goes alone and moves no copies; one whose manifest does not read is held by a stretch (SAF8)", async () => {
    const them = await person();
    await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 3 * 24 * 60 * minute,
      status: "running",
    });
    const kept = await copyIn(them.conversationId, "old-work");
    // A link's upload that never sealed: a part, and no manifest object for any job to have read.
    const orphan = uploadFolder(them.conversationId);
    await blob().put(partKey(orphan, 0), new Uint8Array([7, 7]), {}, ctl);
    const recently = {
      kind: "this_conversation",
      from: new Date(Date.now() - 5 * minute),
      fromOnTheirClock: "five minutes ago",
    } as const;
    await forget(them, { about: [], scope: recently });
    expect(
      (await originalObjects(them.conversationId)).filter((key) =>
        key.startsWith(orphan)
      ),
      "a file nothing could place outlived the forget"
    ).toEqual([]);
    expect(
      await copiesOf(them.conversationId),
      "a folder no job could see took the chat's copies"
    ).toEqual([kept]);
    // A manifest that is there and does not read says no time: a stretch's forget holds the file
    // and names it, never takes it as inside (SAF8), so it moves no copies either.
    const unreadable = uploadFolder(them.conversationId);
    await blob().put(`${unreadable}/m`, new Uint8Array([123]), {}, ctl);
    const held = await forget(them, { about: [], scope: recently });
    expect(
      (await originalObjects(them.conversationId)).filter((key) =>
        key.startsWith(unreadable)
      ),
      "a file whose time could not be read was taken as inside the stretch"
    ).toEqual([`${unreadable}/m`]);
    expect(held.receipt.incomplete).toContain("their_files");
    expect(await copiesOf(them.conversationId)).toEqual([kept]);
    // A topic's forget holds it too and names it (SAF57): an unread manifest says nothing of its
    // kind, so whether it could be proved without the topic is unread, never "not proved".
    const topic = await forget(them, {
      about: ["Figma"],
      scope: { kind: "it" },
    });
    expect(
      (await originalObjects(them.conversationId)).filter((key) =>
        key.startsWith(unreadable)
      )
    ).toEqual([`${unreadable}/m`]);
    expect(topic.receipt.incomplete).toContain("their_files");
  });

  it("a job in a group, which never brought their direct chat's file, keeps its copies when it goes", async () => {
    const them = await person();
    const group = await aGroupOf(them);
    await sendStatement(them, "their own statement", Date.now() - 10 * minute);
    await codeJobRun(them, group.conversationId, {
      startedAt: Date.now() - 5 * minute,
      endedAt: Date.now() - 2 * minute,
      status: "done",
    });
    const kept = await copyIn(group.conversationId, "group-work");
    await forget(them, { about: [], scope: lastHalfHourHere });
    expect(await stillKept(them)).toEqual([]);
    expect(
      await copiesOf(group.conversationId),
      "a group job that could not read their direct chat lost its copies"
    ).toEqual([kept]);
  });
});

/** A task of a job's tree beside its root, as a job's workers are written. */
async function workerOf(who: Person, root: string, conversationId: string) {
  const id = randomUUID();
  await database.insert(backgroundTasks).values({
    id,
    conversationId,
    userId: who.userId,
    market: "us",
    channel: "telegram",
    subjectHash: "0".repeat(64),
    rootId: root,
    parentId: root,
    kind: "code",
    label: "Westpac sheet, part",
    request: "the Westpac rows",
    assignment: "Put the Westpac rows in a sheet.",
    stepLimit: 8,
    deadlineAt: new Date(Date.now() + 60 * minute),
    budgetMicros: 450_000,
    traceId: "1".repeat(32),
    status: "done",
  });
  return id;
}

/** A file a job made, on its row and in the bucket, made then. */
async function madeBy(who: Person, task: string, at: number, title: string) {
  const id = randomUUID();
  const blobKey = `made/${randomUUID()}`;
  await blob().put(
    blobKey,
    new TextEncoder().encode("date,amount\n1,2\n"),
    {},
    ctl
  );
  await database.insert(madeFiles).values({
    id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    taskId: task,
    kind: "document",
    format: "csv",
    title,
    name: `${title.toLowerCase()}.csv`,
    mediaType: "text/csv",
    bytes: 16,
    blobKey,
    createdAt: new Date(at),
    expiresAt: new Date(Date.now() + 24 * 60 * minute),
  });
  return { id, blobKey };
}

async function madeRow(id: string) {
  const [row] = await database
    .select({ id: madeFiles.id })
    .from(madeFiles)
    .where(eq(madeFiles.id, id));
  return row;
}

async function taskWords(task: string) {
  const [row] = await database
    .select({
      label: backgroundTasks.label,
      request: backgroundTasks.request,
      assignment: backgroundTasks.assignment,
      report: backgroundTasks.report,
      delivered: backgroundTasks.deliveredAt,
    })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, task));
  return row;
}

async function linkedFolders(task: string) {
  return (
    await database
      .select({ folder: computeJobFiles.folder, way: computeJobFiles.way })
      .from(computeJobFiles)
      .where(eq(computeJobFiles.taskId, task))
  ).toSorted((a, b) => a.folder.localeCompare(b.folder));
}

const reach = {
  stack: {
    get blob() {
      return blob();
    },
  },
  ctl: () => ctl,
};

/** A recipe of theirs, as a draft keeps one, and a run of it in a state. */
async function recipeRunOf(
  who: Person,
  run: {
    readonly status: "running" | "done";
    readonly figures?: Readonly<Record<string, number>> | undefined;
    readonly made?: readonly { id: string; title: string; kind: "file" }[];
  }
) {
  const recipe = randomUUID();
  await database.insert(codeRecipes).values({
    id: recipe,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    subjectHash: "0".repeat(64),
    name: `Monthly ${recipe.slice(0, 6)}`,
    nameKey: `monthly ${recipe.slice(0, 6)}`,
    spec: {},
    files: [],
    digest: "d".repeat(64),
    expiresAt: new Date(Date.now() + 24 * 60 * minute),
  });
  const id = randomUUID();
  const token = randomUUID();
  await database.insert(codeRecipeRuns).values({
    id,
    recipeId: recipe,
    conversationId: who.conversationId,
    runKey: `manual:${id}`,
    trigger: "manual",
    status: run.status,
    figures: run.figures ?? {},
    made: run.made ?? [],
    digest: "d".repeat(64),
    leaseToken: run.status === "running" ? token : null,
    startedAt: new Date(),
  });
  return { id, token };
}

async function runRow(id: string) {
  const [row] = await database
    .select()
    .from(codeRecipeRuns)
    .where(eq(codeRecipeRuns.id, id));
  return row;
}

describe("the record holds exactly what each job and run was handed (SF24 to SF26)", () => {
  it("a steered turn: the file of an earlier message of the run reaches the job, on the record first, and a forget stops it and takes its words", async () => {
    const them = await person();
    // Burst A carries the statement under its own claim key; burst B steers the turn with words only.
    const statement = await sendStatement(
      them,
      "Westpac October statement",
      Date.now() - 3 * minute
    );
    await database.insert(conversationMessages).values({
      conversationId: them.conversationId,
      channel: "telegram",
      direction: "in",
      body: "can you put it in a spreadsheet?",
      status: "received",
      claimKey: `turn-${randomUUID()}`,
    });
    const task = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now(),
      status: "running",
      recorded: true,
    });
    const messages = sentWith([
      {
        text: "Westpac. Closing balance 4,210.00.",
        name: "westpac-october.pdf",
        kept: statement,
      },
      { text: "", words: "can you put it in a spreadsheet?" },
    ]);
    const handed = theirFilesIn(messages, "Put the statement in a sheet.");
    const linked = await noteHandedFilesInJobs({
      jobs: [{ taskId: task, rootId: task }],
      conversationId: them.conversationId,
      files: handed,
      reach,
    });
    expect(linked).toHaveLength(1);
    expect(
      await recordTheirFiles({ workers: [{ id: task }] }, messages, {
        kind: "code",
        inGroup: false,
        linked,
      })
    ).toBe(1);
    expect(await linkedFolders(task)).toEqual([
      { folder: statement.folder, way: "started" },
    ]);
    // Where our note sits in a message of its own beside the framed file, the run's note places it.
    const apart = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now(),
      status: "running",
      recorded: true,
    });
    const [framedOnly] = sentWith([
      {
        text: "Westpac. Closing balance 4,210.00.",
        name: "westpac-october.pdf",
      },
    ]);
    if (!framedOnly) throw new Error("no message");
    await noteHandedFilesInJobs({
      jobs: [{ taskId: apart, rootId: apart }],
      conversationId: them.conversationId,
      files: theirFilesIn([
        framedOnly,
        {
          role: "system",
          content: keptForCodeNote([{ ...statement, kind: "pdf" }]) ?? "",
        },
        { role: "user", content: "can you put it in a spreadsheet?" },
      ]),
      reach,
    });
    expect(await linkedFolders(apart)).toEqual([
      { folder: statement.folder, way: "started" },
    ]);
    const forgotten = await forget(them, {
      about: ["Westpac"],
      scope: { kind: "it" },
    });
    expect(await stillKept(them)).toEqual([]);
    expect(await statusOf(task)).toEqual({
      status: "cancelled",
      stopReason: "erased",
    });
    expect(await evidenceOf(task)).toEqual([]);
    expect((await statusOf(apart))?.status).toBe("cancelled");
    expect(forgotten.receipt.stoppedForFiles).toBe(2);
  });

  it("links exactly the files handed: an older file not named stays out, and a forget of it alone leaves the job; one named comes in; one whose send kept nothing never reaches the evidence", async () => {
    const them = await person();
    const old = await sendStatement(
      them,
      "September statement",
      Date.now() - 3 * 60 * minute
    );
    const fresh = await sendStatement(
      them,
      "October statement",
      Date.now() - 10 * minute
    );
    const messages = sentWith([
      { text: "September rows.", name: "september.pdf", kept: old },
      "reply",
      { text: "October rows.", name: "october.pdf", kept: fresh },
    ]);
    const task = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now(),
      status: "running",
      recorded: true,
    });
    await noteHandedFilesInJobs({
      jobs: [{ taskId: task, rootId: task }],
      conversationId: them.conversationId,
      files: theirFilesIn(messages, "Put October in a sheet."),
      reach,
    });
    expect(await linkedFolders(task)).toEqual([
      { folder: fresh.folder, way: "started" },
    ]);
    // A held window that holds only the older file: the job never had it, and runs on.
    const stopped: string[][] = [];
    const window = await forgetTheirFiles({
      conversationIds: [them.conversationId],
      since: new Date(Date.now() - 4 * 60 * minute),
      until: new Date(Date.now() - 2 * 60 * minute),
      held: false,
      market: "us",
      stopJobs: (roots) => {
        stopped.push([...roots]);
        return Promise.resolve(roots.length);
      },
    });
    expect(window.files).toBe(1);
    expect(await stillKept(them)).toEqual([fresh.name]);
    expect(stopped).toEqual([]);
    expect((await statusOf(task))?.status).toBe("running");
    // An assignment that names the earlier file by its own name brings it in, linked the same way.
    const both = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now(),
      status: "running",
      recorded: true,
    });
    const again = await sendStatement(
      them,
      "September statement again",
      Date.now() - 9 * minute
    );
    await noteHandedFilesInJobs({
      jobs: [{ taskId: both, rootId: both }],
      conversationId: them.conversationId,
      files: theirFilesIn(
        sentWith([
          { text: "September again.", name: "september.pdf", kept: again },
          "reply",
          { text: "October rows.", name: "october.pdf", kept: fresh },
        ]),
        "Check october.pdf against september.pdf."
      ),
      reach,
    });
    expect((await linkedFolders(both)).map((row) => row.folder)).toEqual(
      [again.folder, fresh.folder].toSorted()
    );
    // A file whose send kept nothing (no "Kept for code" note): nothing a forget could place, so
    // its words stay out (fail closed).
    const unkept = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now(),
      status: "running",
      recorded: true,
    });
    const unkeptMessages = sentWith([
      { text: "November rows.", name: "november.pdf" },
    ]);
    const none = await noteHandedFilesInJobs({
      jobs: [{ taskId: unkept, rootId: unkept }],
      conversationId: them.conversationId,
      files: theirFilesIn(unkeptMessages),
      reach,
    });
    expect(none).toEqual([]);
    expect(
      await recordTheirFiles({ workers: [{ id: unkept }] }, unkeptMessages, {
        kind: "code",
        inGroup: false,
        linked: none,
      })
    ).toBe(0);
    expect(await evidenceOf(unkept)).toEqual([]);
  });

  it("the earlier file our code picked is on the record at the start, and a forget of it stops the job", async () => {
    const them = await person();
    const statement = await sendStatement(
      them,
      "A statement from before",
      Date.now() - 20 * minute
    );
    const picked = await thatStatement(them);
    expect(picked?.original.folder).toBe(statement.folder);
    const task = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now(),
      status: "running",
      recorded: true,
    });
    await noteHandedFilesInJobs({
      jobs: [{ taskId: task, rootId: task }],
      conversationId: them.conversationId,
      files: [],
      picked: { folder: statement.folder },
      reach,
    });
    expect(await linkedFolders(task)).toEqual([
      { folder: statement.folder, way: "picked" },
    ]);
    await forget(them, { about: [], scope: lastHalfHourHere });
    expect((await statusOf(task))?.status).toBe("cancelled");
  });

  it("a job restored from a copy of a job off the record is off it too, and a forget takes its chat's copies by the fail-closed path; one built on a copy from before the file came keeps its own", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    const chatC = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: `third-${them.externalId}`,
      userId: them.userId,
      market: "us",
    });
    await sendStatement(them, "A statement", Date.now() - 25 * minute);
    const older = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      status: "running",
    });
    const project = await projectFor(them.conversationId);
    const early = await savedCopy(project, older, Date.now() - 60 * minute);
    const late = await savedCopy(
      project,
      older,
      Date.now() - 20 * minute,
      true
    );
    const restoredJob = async (
      conversationId: string,
      base: { id: string },
      savedAt: number
    ) => {
      const task = await codeJobRun(them, conversationId, {
        startedAt: Date.now() - 15 * minute,
        status: "running",
        recorded: true,
      });
      await database
        .update(computeJobs)
        .set({ baseSnapshotId: base.id })
        .where(eq(computeJobs.taskId, task));
      await inheritJobFiles(database, {
        taskId: task,
        fromTaskId: older,
        savedAt: new Date(savedAt),
        at: Date.now() - 15 * minute,
      });
      return task;
    };
    const fromLate = await restoredJob(
      chatB.conversationId,
      late,
      Date.now() - 20 * minute
    );
    const fromEarly = await restoredJob(chatC, early, Date.now() - 60 * minute);
    const recordedOf = async (task: string) =>
      (
        await database
          .select({ recorded: computeJobs.filesRecorded })
          .from(computeJobs)
          .where(eq(computeJobs.taskId, task))
      )[0]?.recorded;
    expect(await recordedOf(fromLate)).toBe(false);
    expect(await recordedOf(fromEarly)).toBe(false);
    const machine = await machineOf(fromLate, chatB.conversationId);
    await copyIn(chatB.conversationId, "b-work");
    const inC = await copyIn(chatC, "c-work");
    const forgotten = await forget(them, {
      about: [],
      scope: lastHalfHourHere,
    });
    expect(
      await copiesOf(chatB.conversationId),
      "a job built on the older job's copy from after the file kept its chat's copies"
    ).toEqual([]);
    expect(await copiesOf(chatC)).toEqual([inC]);
    // Off the record, it is never stopped on a guess (SF21).
    expect((await statusOf(fromLate))?.status).toBe("running");
    expect(state.destroyed).not.toContain(`fake~${machine}`);
    expect(forgotten.receipt.stoppedForFiles).toBe(0);
    // A job restored from a job on the record stays on it.
    const recordedBase = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 10 * minute,
      status: "done",
      endedAt: Date.now() - 5 * minute,
      recorded: true,
    });
    const onRecord = await codeJobRun(them, chatB.conversationId, {
      startedAt: Date.now(),
      status: "running",
      recorded: true,
    });
    await inheritJobFiles(database, {
      taskId: onRecord,
      fromTaskId: recordedBase,
      savedAt: new Date(),
      at: Date.now(),
    });
    expect(await recordedOf(onRecord)).toBe(true);
    // A copy no job we know saved may hold anything: off the record.
    const noKnownJob = await codeJobRun(them, chatB.conversationId, {
      startedAt: Date.now(),
      status: "running",
      recorded: true,
    });
    await inheritJobFiles(database, {
      taskId: noKnownJob,
      fromTaskId: undefined,
      savedAt: new Date(),
      at: Date.now(),
    });
    expect(await recordedOf(noKnownJob)).toBe(false);
  });

  it("a linked job loses every word: all its tree's evidence, its request, assignment and report, and what it made after it held the file; a job not linked keeps all of its own", async () => {
    const them = await person();
    const statement = await sendStatement(
      them,
      "the statement",
      Date.now() - 20 * minute
    );
    const task = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 18 * minute,
      endedAt: Date.now() - 2 * minute,
      status: "done",
      recorded: true,
      request: "Westpac statement to a sheet",
    });
    await database
      .update(backgroundTasks)
      .set({
        label: "Westpac sheet",
        report: {
          claims: [],
          could_not_check: [],
          question: "Is the closing balance 4,210.00?",
        },
      })
      .where(eq(backgroundTasks.id, task));
    const worker = await workerOf(them, task, them.conversationId);
    await brought(
      task,
      statement,
      them.conversationId,
      Date.now() - 15 * minute
    );
    await database.insert(taskEvidence).values([
      // None of these names the file, and each may carry it.
      {
        taskId: task,
        id: "printed",
        kind: "execution",
        source: "python_session",
        text: "Row 1: 2026-10-01, 4,210.00",
      },
      {
        taskId: worker,
        id: "fanned",
        kind: "page",
        source: "fan_out",
        text: "Its words: closing balance 4,210.00",
      },
      {
        taskId: task,
        id: "their-words",
        kind: "their_file",
        source: "their_words",
        text: "Their own words, as they wrote them to us:\nmy Westpac one",
      },
    ]);
    const before = await madeBy(them, task, Date.now() - 40 * minute, "Before");
    const after = await madeBy(them, worker, Date.now() - 5 * minute, "Sheet");
    const other = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 18 * minute,
      status: "running",
      recorded: true,
    });
    await database.insert(taskEvidence).values({
      taskId: other,
      id: "other-printed",
      kind: "execution",
      source: "python_session",
      text: "Printed 3 rows of another sheet.",
    });
    await forget(them, { about: ["Westpac"], scope: { kind: "it" } });
    expect(await evidenceOf(task)).toEqual([]);
    expect(await evidenceOf(worker)).toEqual([]);
    const emptied = await Promise.all([task, worker].map(taskWords));
    for (const words of emptied) {
      expect(words).toMatchObject({
        label: "that",
        request: "",
        assignment: "",
        report: null,
      });
      expect(words?.delivered).not.toBeNull();
    }
    expect(await madeRow(after.id), "what it made from the file stayed").toBe(
      undefined
    );
    expect(await inStore(after.blobKey)).toBe(false);
    // Made before it held the file: the record leaves its row (the topic's own check of what a
    // made file says is apart, and this test's stack cannot read one back, so it ends its bytes).
    expect(await madeRow(before.id)).toEqual({ id: before.id });
    expect(await evidenceOf(other)).toEqual(["other-printed"]);
    expect((await statusOf(other))?.status).toBe("running");
  });

  it("a recipe run reads their file only on the record; a forget of it ends a run still going and what a finished one made, and no other run", async () => {
    const them = await person();
    const statement = await sendStatement(
      them,
      "the statement",
      Date.now() - 10 * minute
    );
    const going = await recipeRunOf(them, { status: "running" });
    const bring = recipeBringer({
      runId: going.id,
      conversationId: them.conversationId,
      store: blob(),
      ctl,
      now: Date.now(),
    });
    const read = await bring({
      kind: "newest_file",
      as: "statement",
      types: ["pdf"],
      label: "the statement",
    });
    expect(read.outcome).toBe("brought");
    const runFiles = await database
      .select({ folder: codeRecipeRunFiles.folder })
      .from(codeRecipeRunFiles)
      .where(eq(codeRecipeRunFiles.runId, going.id));
    expect(runFiles).toEqual([{ folder: statement.folder }]);
    const finishedTask = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 60 * minute,
      status: "done",
      endedAt: Date.now() - 50 * minute,
    });
    const made = await madeBy(
      them,
      finishedTask,
      Date.now() - 60 * minute,
      "Run"
    );
    const finished = await recipeRunOf(them, {
      status: "done",
      figures: { total: 4210 },
      made: [{ id: made.id, title: "Run", kind: "file" }],
    });
    await noteRecipeRunFile(database, {
      runId: finished.id,
      conversationId: them.conversationId,
      folder: statement.folder,
      at: Date.now(),
    });
    const elsewhere = await recipeRunOf(them, {
      status: "done",
      figures: { total: 12 },
    });
    const forgotten = await forget(them, {
      about: ["Westpac"],
      scope: { kind: "it" },
    });
    expect(await runRow(going.id)).toMatchObject({
      status: "failed",
      failure: "input_missing",
      leaseToken: null,
      figures: {},
      made: [],
    });
    expect(await recipeRunForgotten(database, going.id)).toBe(true);
    // Its own finish finds it ended and keeps nothing.
    expect(
      await finishRecipeRun(database, {
        runId: going.id,
        token: going.token,
        outcome: { status: "done", figures: { total: 1 }, made: [] },
        now: Date.now(),
      })
    ).toBeUndefined();
    expect(await runRow(finished.id)).toMatchObject({ figures: {}, made: [] });
    expect(await madeRow(made.id)).toBe(undefined);
    expect(await inStore(made.blobKey)).toBe(false);
    expect(await runRow(elsewhere.id)).toMatchObject({
      figures: { total: 12 },
    });
    expect(forgotten.receipt.stoppedForFiles).toBe(1);
    expect(
      await database
        .select()
        .from(codeRecipeRunFiles)
        .where(eq(codeRecipeRunFiles.folder, statement.folder))
    ).toEqual([]);
  });
});

/** A save a machine sealed into the bucket, offered to the project as its session ends. */
async function lateSave(projectId: string, taskId: string) {
  const key = `sealed/${randomUUID()}`;
  await blob().put(key, new Uint8Array([7, 7, 7]), {}, ctl);
  const outcome = await recordProjectSave({
    job: {
      spec: { id: "ref", generation: 0, sealTo: "age1test" },
      projectId,
      baseSnapshotId: null,
      baseSha256: undefined,
    },
    saved: { generation: 1, snapshot: key, bytes: 3 },
    restored: true,
    market: "us",
    taskId,
  });
  const rows = await database
    .select({ id: computeSnapshots.id })
    .from(computeSnapshots)
    .where(eq(computeSnapshots.objectKey, key));
  return { key, outcome, rows: rows.length };
}

describe("a forget's reach holds after it, and reaches what they asked by kind (FGT)", () => {
  it("a save the machine lands after a forget reached its job is refused and its bytes go; a job it never reached still saves (FGT2)", async () => {
    const them = await person();
    const reached = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      status: "running",
      recorded: true,
    });
    const untouched = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      status: "running",
      recorded: true,
    });
    const project = await projectFor(them.conversationId);
    const file = await sendStatement(
      them,
      "December statement",
      Date.now() - 20 * minute
    );
    await brought(reached, file, them.conversationId, Date.now() - 15 * minute);
    await forget(them, { about: [], scope: lastHalfHourHere });
    expect((await statusOf(reached))?.stopReason).toBe("erased");
    // Its machine's last save, sealed with the project's kept key after the copies were read.
    const late = await lateSave(project, reached);
    expect(late.outcome, "a save after the forget became a copy").toBe(
      undefined
    );
    expect(late.rows).toBe(0);
    expect(await inStore(late.key), "the late save's bytes stayed").toBe(false);
    const fine = await lateSave(project, untouched);
    expect(fine.outcome).toBeDefined();
    expect(fine.rows).toBe(1);
    expect(await inStore(fine.key)).toBe(true);
  });

  it("'delete my voice notes' reaches the jobs that used one: stopped, its machine ended, its copies from then and its words gone, and said; a job that never had one runs on (FGT3)", async () => {
    const them = await person();
    const voice = new Uint8Array([
      0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 4, 3, 2, 1,
    ]);
    const [note] = (
      await keepTheirOriginals(
        [
          {
            index: 0,
            bytes: voice,
            format: {
              kind: "audio",
              mediaType: "audio/mp4",
              extension: "m4a",
            },
          },
        ],
        { conversationId: them.conversationId, messageIds: ["1"] },
        blob(),
        ctl,
        Date.now() - 20 * minute
      )
    ).kept;
    if (!note) throw new Error("not kept");
    const used = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      status: "running",
      recorded: true,
    });
    const other = await codeJobRun(them, them.conversationId, {
      startedAt: Date.now() - 2 * 60 * minute,
      status: "running",
      recorded: true,
    });
    const machine = await machineOf(used, them.conversationId);
    const otherMachine = await machineOf(other, them.conversationId);
    const project = await projectFor(them.conversationId);
    const before = await savedCopy(project, used, Date.now() - 30 * minute);
    await brought(used, note, them.conversationId, Date.now() - 15 * minute);
    const after = await savedCopy(project, used, Date.now() - 10 * minute);
    const othersCopy = await savedCopy(project, other, Date.now() - 5 * minute);
    await database.insert(taskEvidence).values({
      taskId: used,
      id: "heard-it",
      kind: "file_readback",
      source: "run_code",
      text: "Transcribed the voice note.",
    });
    told.length = 0;
    await answerVoiceAsk({
      person: {
        userId: them.userId,
        workspaceId: them.workspaceId,
        subject: "a".repeat(32),
        channel: "telegram",
        market: "us",
        conversation: { channel: "telegram", conversationId: them.externalId },
      },
      key: "rights:voice-fg3",
      ask: "voice_delete",
    });
    const words = controlPlane.copy.rights;
    expect(told.at(-1)).toBe(
      `${words.voiceDeleted.replaceAll("{{count}}", "1")} ${words.voiceJobsStopped} ${words.voiceJobsCleared}`
    );
    expect(await stillKept(them)).toEqual([]);
    expect(
      await statusOf(used),
      "a job that used the voice note ran on"
    ).toEqual({ status: "cancelled", stopReason: "erased" });
    expect(state.destroyed).toContain(`fake~${machine}`);
    expect(await inStore(after.key), "its copy holding the note stayed").toBe(
      false
    );
    expect(await inStore(before.key)).toBe(true);
    expect(await evidenceOf(used)).toEqual([]);
    expect(await linkedFolders(used)).toEqual([]);
    // The job that never had it keeps everything, and nothing is said of it.
    expect((await statusOf(other))?.status).toBe("running");
    expect(state.destroyed).not.toContain(`fake~${otherMachine}`);
    expect(await inStore(othersCopy.key)).toBe(true);
  });

  it("forget the last hour takes what their own address filed and sent for them then, and nothing from before; one chat takes only what was told in it (FGT4)", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    const filedAt = async (vendor: string, at: number, toldIn?: string) => {
      const [row] = await database
        .insert(filedItems)
        .values({
          userId: them.userId,
          kind: "order",
          sourceId: randomUUID(),
          facts: { title: `Order from ${vendor}`, vendor },
          receivedAt: new Date(at),
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * minute),
          createdAt: new Date(at),
        })
        .returning({ id: filedItems.id });
      if (!row) throw new Error("not filed");
      if (toldIn !== undefined) {
        await database.insert(conversationMessages).values({
          conversationId: toldIn,
          channel: "telegram",
          direction: "out",
          body: `Filed your order from ${vendor}.`,
          status: "sent",
          idempotencyKey: `proactive:filed:${row.id}`,
          createdAt: new Date(at),
        });
      }
      return row.id;
    };
    const sentAt = async (subject: string, at: number) => {
      await database.insert(agentMailSent).values({
        userId: them.userId,
        tag: randomUUID().slice(0, 12),
        recipients: ["a".repeat(16)],
        subject,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * minute),
        createdAt: new Date(at),
      });
    };
    const filedNow = async () =>
      (
        await database
          .select({ facts: filedItems.facts })
          .from(filedItems)
          .where(eq(filedItems.userId, them.userId))
      )
        .map(({ facts }) => JSON.stringify(facts))
        .toSorted();
    const sentNow = async () =>
      (
        await database
          .select({ subject: agentMailSent.subject })
          .from(agentMailSent)
          .where(eq(agentMailSent.userId, them.userId))
      )
        .map(({ subject }) => subject)
        .toSorted();
    // One chat first: only the filing told in it goes.
    await filedAt("Myntra", Date.now() - 12 * minute, them.conversationId);
    await filedAt("Nykaa", Date.now() - 12 * minute, chatB.conversationId);
    const here = await forget(them, { about: [], scope: lastHalfHourHere });
    expect(await filedNow()).toEqual([
      JSON.stringify({ title: "Order from Nykaa", vendor: "Nykaa" }),
    ]);
    expect(here.receipt.memories).toBe(1);
    // Every chat: what came in the stretch goes, filed or sent, and nothing from before it.
    await filedAt("Amazon", Date.now() - 10 * minute);
    await filedAt("Flipkart", Date.now() - 3 * 60 * minute);
    await sentAt("Re: the refund for order 4471", Date.now() - 5 * minute);
    await sentAt("Re: last month's invoice", Date.now() - 3 * 60 * minute);
    const everywhere = await forget(them, { about: [], scope: lastHour });
    expect(await filedNow(), "a filing from the stretch stayed").toEqual([
      JSON.stringify({ title: "Order from Flipkart", vendor: "Flipkart" }),
    ]);
    expect(
      await sentNow(),
      "a mail sent for them then is still on record"
    ).toEqual(["Re: last month's invoice"]);
    expect(everywhere.receipt.memories).toBe(2);
    expect(everywhere.receipt.incomplete).toEqual([]);
  });

  it("forget this conversation takes the voice note's list made in it, and leaves one from before and one of another chat (FGT7)", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    const cardAt = async (
      conversationId: string,
      heading: string,
      at: number
    ) => {
      const tag = randomUUID().slice(0, 8);
      await database.insert(actionCards).values({
        conversationId,
        userId: them.userId,
        market: "us",
        channel: "telegram",
        subjectHash: "a".repeat(32),
        tag,
        source: "voice",
        kind: "voice",
        card: { tag, kind: "voice", heading, notes: [], rows: [] },
        createdAt: new Date(at),
        updatedAt: new Date(at),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * minute),
      });
    };
    const headings = async () =>
      (
        await database
          .select({ card: actionCards.card })
          .from(actionCards)
          .where(eq(actionCards.userId, them.userId))
      )
        .map(({ card }) => card.heading)
        .toSorted();
    await cardAt(
      them.conversationId,
      "Call the plumber",
      Date.now() - 10 * minute
    );
    await cardAt(
      them.conversationId,
      "Renew the lease",
      Date.now() - 3 * 60 * minute
    );
    await cardAt(
      chatB.conversationId,
      "Book the dentist",
      Date.now() - 10 * minute
    );
    const forgotten = await forget(them, {
      about: [],
      scope: lastHalfHourHere,
    });
    expect(await headings(), "a list from the stretch stayed").toEqual([
      "Book the dentist",
      "Renew the lease",
    ]);
    expect(forgotten.receipt.memories).toBe(1);
  });
});

// SXR9: the mail they wrote to their agent ----------------------------------------------------------

/** A key this deployment does not have, so a line sealed under it opens under none (DAR13). */
const lostKeys = fieldKeysOf(randomBytes(32).toString("base64"), undefined);

/**
 * A mail they wrote to their agent, taken as their message (EMC1) and kept as `takeAsMessage` keeps
 * it: its row a moment before its line in their chat, which goes by the event id the answer's
 * claim reads it by. Taken up by a turn of its own unless `claimKey` says otherwise (null: no turn
 * has taken it up yet).
 */
async function aMailOf(
  who: Person,
  mail: {
    readonly subject: string;
    readonly words: string;
    readonly at: number;
    readonly claimKey?: string | null | undefined;
    readonly conversationId?: string | undefined;
    readonly replyTo?: string | undefined;
    /** Its line's words sealed under a key we no longer hold. */
    readonly lostKey?: boolean | undefined;
    /** Its line not stored yet, as for the moment its row is kept before it (SXR15). */
    readonly noLineYet?: boolean | undefined;
  }
) {
  const sourceId = `em_${randomUUID()}`;
  const conversationId = mail.conversationId ?? who.conversationId;
  const providerEventId = `telegram:agent-mail:${sourceId}`;
  const messageId = `<${sourceId}@mail.example.com>`;
  const [row] = await database
    .insert(agentMailMessages)
    .values({
      userId: who.userId,
      sourceId,
      conversationId,
      providerEventId,
      replyTo: mail.replyTo ?? "yash@example.com",
      messageId,
      references: ["<earlier@mail.example.com>"],
      subject: mail.subject,
      expiresAt: new Date(Date.now() + 24 * 60 * minute),
      createdAt: new Date(mail.at),
    })
    .returning({ id: agentMailMessages.id });
  if (!row) throw new Error("no mail kept");
  const claimKey =
    mail.claimKey === undefined ? `turn-${randomUUID()}` : mail.claimKey;
  const lineAt = new Date(mail.at + 3);
  const ids = {
    id: row.id,
    claimKey,
    providerEventId,
    conversationId,
    messageId,
  };
  // Its line comes later, by `itsLineComes`.
  if (mail.noLineYet === true) return ids;
  if (mail.lostKey === true) {
    await client.query(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, provider_event_id, claim_key, created_at)
       VALUES ($1, 'telegram', 'in', $2, 'received', $3, $4, $5)`,
      [
        conversationId,
        sealFieldWith(lostKeys, "conversation_messages.body", mail.words),
        providerEventId,
        claimKey,
        lineAt.toISOString(),
      ]
    );
  } else {
    await database.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "in",
      body: mail.words,
      status: "received",
      providerEventId,
      claimKey,
      createdAt: lineAt,
    });
  }
  return ids;
}
type Mail = Awaited<ReturnType<typeof aMailOf>>;

/** A mail's line, stored now, taken up by its own turn, as the way in stores it (SXR15). */
async function itsLineComes(mail: Mail, words: string) {
  await database.insert(conversationMessages).values({
    conversationId: mail.conversationId,
    channel: "telegram",
    direction: "in",
    body: words,
    status: "received",
    providerEventId: mail.providerEventId,
    claimKey: mail.claimKey,
  });
}

/** What a mail's row keeps now, and whether it is closed, so no answer can come of it. */
async function mailRow(mail: Mail) {
  const [row] = await database
    .select({
      subject: agentMailMessages.subject,
      replyTo: agentMailMessages.replyTo,
      messageId: agentMailMessages.messageId,
      references: agentMailMessages.references,
      answeredAt: agentMailMessages.answeredAt,
    })
    .from(agentMailMessages)
    .where(eq(agentMailMessages.id, mail.id));
  if (!row) return undefined;
  const { answeredAt, ...kept } = row;
  return { ...kept, closed: answeredAt !== null };
}

/** Whether a mail's line is still in their chat. */
async function lineStays(mail: Mail) {
  const rows = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(eq(conversationMessages.providerEventId, mail.providerEventId));
  return rows.length > 0;
}

/** A row that keeps nothing of its mail, and that no answer can come of. */
const keepsNothing = {
  subject: "",
  replyTo: null,
  messageId: null,
  references: null,
  closed: true,
};

/** The answer by email its turn's reply would send now (EMC5): to whom, under what, threaded how. */
async function answerNow(mail: Mail) {
  if (mail.claimKey === null) return undefined;
  const claimed = await claimMailAnswer(database, {
    conversationId: mail.conversationId,
    turnKey: mail.claimKey,
    answerableSince: new Date(Date.now() - 24 * 60 * minute),
  });
  return claimed === undefined
    ? undefined
    : {
        to: claimed.replyTo,
        subject: answerSubject(
          claimed.subject,
          controlPlane.copy.agentMail.answerNoSubject
        ),
        threads: [claimed.messageId, ...claimed.references],
      };
}

describe("a forget reaches the mail they wrote to their agent (SXR9)", () => {
  it("forget X: a subject that alone says it goes, the answer goes without it, and a mail it does not name keeps its own", async () => {
    const them = await person();
    const goa = await aMailOf(them, {
      subject: "Re: The Goa trip",
      words: "What time do we leave?",
      at: Date.now() - 10 * minute,
    });
    const dinner = await aMailOf(them, {
      subject: "Dinner on Friday",
      words: "Book a table for six.",
      at: Date.now() - 8 * minute,
    });
    const forgotten = await forget(them, { about: ["Goa"] });
    expect(await mailRow(goa), "the subject that says it stayed").toEqual({
      subject: "",
      replyTo: "yash@example.com",
      messageId: goa.messageId,
      references: ["<earlier@mail.example.com>"],
      closed: false,
    });
    expect(await mailRow(dinner)).toMatchObject({
      subject: "Dinner on Friday",
      replyTo: "yash@example.com",
      closed: false,
    });
    // Its line said nothing of it: no message went or lost a word, and nothing is said unreached.
    expect(forgotten.receipt.messages).toBe(0);
    expect(forgotten.receipt.incomplete).toEqual([]);
    const answer = await answerNow(goa);
    expect(answer).toMatchObject({
      to: "yash@example.com",
      subject: controlPlane.copy.agentMail.answerNoSubject,
    });
    expect(JSON.stringify(answer)).not.toMatch(/goa/iu);
    expect((await answerNow(dinner))?.subject).toBe("Re: Dinner on Friday");
  });

  it("everything about X: a mail whose line says it goes whole, and its row keeps nothing and answers nothing", async () => {
    const them = await person();
    const mail = await aMailOf(them, {
      subject: "Plans",
      words: "The Goa trip is on for March.",
      at: Date.now() - 10 * minute,
    });
    const forgotten = await forget(them, {
      about: ["Goa"],
      scope: { kind: "everything_about" },
    });
    expect(await lineStays(mail)).toBe(false);
    expect(await mailRow(mail)).toEqual(keepsNothing);
    expect(await answerNow(mail)).toBeUndefined();
    expect(forgotten.receipt.messages).toBe(1);
    expect(forgotten.receipt.incomplete).toEqual([]);
  });

  it("forget X where the address it came from says it: no answer can go there, and the row keeps nothing", async () => {
    const them = await person();
    const mail = await aMailOf(them, {
      subject: "Packing list",
      words: "Add sunscreen.",
      replyTo: "goa.trips@example.com",
      at: Date.now() - 10 * minute,
    });
    const forgotten = await forget(them, { about: ["Goa"] });
    expect(await mailRow(mail)).toEqual(keepsNothing);
    expect(await answerNow(mail)).toBeUndefined();
    // The line stays as it was: it never said it.
    expect(await lineStays(mail)).toBe(true);
    expect(forgotten.receipt.messages).toBe(0);
  });

  it("under a legal hold the row keeps what it holds, as the record does, and no answer carries what they named", async () => {
    const them = await person();
    const mail = await aMailOf(them, {
      subject: "Re: The Goa trip",
      words: "What time do we leave?",
      at: Date.now() - 10 * minute,
    });
    const other = await aMailOf(them, {
      subject: "Dinner on Friday",
      words: "Book a table for six.",
      at: Date.now() - 8 * minute,
    });
    const [hold] = await database
      .insert(auditLegalHolds)
      .values({ reasonCode: "litigation" })
      .returning({ id: auditLegalHolds.id });
    if (!hold) throw new Error("no hold");
    try {
      const forgotten = await forget(them, { about: ["Goa"] });
      expect(forgotten.receipt.held).toBe(true);
      expect(await mailRow(mail)).toMatchObject({
        subject: "Re: The Goa trip",
        replyTo: "yash@example.com",
        closed: true,
      });
      expect(await answerNow(mail)).toBeUndefined();
      expect((await answerNow(other))?.subject).toBe("Re: Dinner on Friday");
    } finally {
      await database
        .delete(auditLegalHolds)
        .where(eq(auditLegalHolds.id, hold.id));
    }
  });

  it("forget the last 45 minutes takes that stretch's mail rows, one kept a moment before its line included, and leaves the asking mail, one no turn has taken up yet and one from before", async () => {
    const them = await person();
    const from = Date.now() - 45 * minute;
    const before = await aMailOf(them, {
      subject: "Old plans",
      words: "From before the stretch.",
      at: Date.now() - 3 * 60 * minute,
    });
    // Its row kept 3 ms before the stretch starts and its line at the start, as a stretch that
    // starts at its first line, this conversation's (`exchangeStartOf`), holds it.
    const atTheStart = await aMailOf(them, {
      subject: "Flat viewing",
      words: "Viewing at 5.",
      at: from - 3,
    });
    const inIt = await aMailOf(them, {
      subject: "Rent",
      words: "Rent is due on Monday.",
      at: Date.now() - 20 * minute,
    });
    const asking = `turn-${randomUUID()}`;
    const askingMail = await aMailOf(them, {
      subject: "Tidy up",
      words: "Forget the last 45 minutes.",
      at: Date.now() - minute,
      claimKey: asking,
    });
    const waiting = await aMailOf(them, {
      subject: "Just in",
      words: "One more thing.",
      at: Date.now() - 30_000,
      claimKey: null,
    });
    const forgotten = await forget(
      them,
      {
        about: [],
        scope: {
          kind: "since",
          from: new Date(from),
          fromOnTheirClock: "45 minutes ago",
        },
      },
      asking
    );
    expect(await mailRow(atTheStart)).toEqual(keepsNothing);
    expect(await mailRow(inIt)).toEqual(keepsNothing);
    const outside = await Promise.all(
      [before, askingMail, waiting].map(mailRow)
    );
    for (const row of outside) {
      expect(
        row,
        "a mail outside what the stretch took was reached"
      ).toMatchObject({ replyTo: "yash@example.com", closed: false });
    }
    expect((await answerNow(askingMail))?.subject).toBe("Re: Tidy up");
    // Exactly the two lines that went, nothing counted as remembered, nothing said unreached.
    expect(forgotten.receipt.messages).toBe(2);
    expect(forgotten.receipt.memories).toBe(0);
    expect(forgotten.receipt.incomplete).toEqual([]);
  });

  it("forget this conversation takes this chat's mail rows and leaves another chat's", async () => {
    const them = await person();
    const chatB = await anotherChat(them);
    const here = await aMailOf(them, {
      subject: "Here",
      words: "Said here.",
      at: Date.now() - 10 * minute,
    });
    const there = await aMailOf(them, {
      subject: "There",
      words: "Said there.",
      at: Date.now() - 10 * minute,
      conversationId: chatB.conversationId,
    });
    await forget(them, { about: [], scope: lastHalfHourHere });
    expect(await mailRow(here)).toEqual(keepsNothing);
    expect(await mailRow(there)).toMatchObject({
      subject: "There",
      replyTo: "yash@example.com",
      closed: false,
    });
  });

  it("forget what they said about X in the last hour: a mail whose line says it goes, one whose subject alone says it loses only that, and the rest stays", async () => {
    const them = await person();
    const says = await aMailOf(them, {
      subject: "Flights",
      words: "The Goa flights are booked.",
      at: Date.now() - 20 * minute,
    });
    const subjectOnly = await aMailOf(them, {
      subject: "Re: The Goa trip",
      words: "What time?",
      at: Date.now() - 15 * minute,
    });
    const neither = await aMailOf(them, {
      subject: "Sunday",
      words: "Call mum.",
      at: Date.now() - 10 * minute,
    });
    // The asking mail itself: its line stays, as the asking turn's own does, and its subject,
    // which says it, never rides the answer to it.
    const asking = `turn-${randomUUID()}`;
    const askingMail = await aMailOf(them, {
      subject: "Re: The Goa trip",
      words: "Forget what I said about it this last hour.",
      at: Date.now() - minute,
      claimKey: asking,
    });
    const forgotten = await forget(
      them,
      { about: ["Goa"], scope: lastHour },
      asking
    );
    expect(await lineStays(askingMail)).toBe(true);
    expect(await mailRow(askingMail)).toMatchObject({
      subject: "",
      replyTo: "yash@example.com",
      closed: false,
    });
    expect((await answerNow(askingMail))?.subject).toBe(
      controlPlane.copy.agentMail.answerNoSubject
    );
    expect(await lineStays(says)).toBe(false);
    expect(await mailRow(says)).toEqual(keepsNothing);
    expect(await mailRow(subjectOnly)).toMatchObject({
      subject: "",
      replyTo: "yash@example.com",
      closed: false,
    });
    expect(await mailRow(neither)).toMatchObject({
      subject: "Sunday",
      replyTo: "yash@example.com",
      closed: false,
    });
    expect(forgotten.receipt.messages).toBe(1);
    expect(forgotten.receipt.incomplete).toEqual([]);
  });

  it("a mail whose line no key opens: forget X takes the line and all its row keeps, counts it, and finishes", async () => {
    const them = await person();
    const lost = await aMailOf(them, {
      subject: "Weekend",
      words: "words nobody can open now",
      at: Date.now() - 10 * minute,
      lostKey: true,
    });
    const kept = await aMailOf(them, {
      subject: "Dinner on Friday",
      words: "Book a table for six.",
      at: Date.now() - 8 * minute,
    });
    state.points.length = 0;
    const forgotten = await forget(them, { about: ["Goa"] });
    expect(await lineStays(lost)).toBe(false);
    expect(await mailRow(lost)).toEqual(keepsNothing);
    expect(await answerNow(lost)).toBeUndefined();
    expect(await mailRow(kept)).toMatchObject({
      subject: "Dinner on Friday",
      closed: false,
    });
    expect(forgotten.receipt.messages).toBe(1);
    expect(forgotten.receipt.incomplete).toEqual([]);
    expect(
      state.points.filter(
        ({ name, labels }) =>
          name === "forget.rows" && labels.kind === "mail_messages"
      )
    ).toEqual([expect.objectContaining({ value: 1 })]);
  });

  it("a mail whose line no key opens, in a stretch: the line and all its row keeps go, counted, and the stretch finishes", async () => {
    const them = await person();
    const lost = await aMailOf(them, {
      subject: "Weekend",
      words: "words nobody can open now",
      at: Date.now() - 10 * minute,
      lostKey: true,
    });
    state.points.length = 0;
    const forgotten = await forget(them, { about: [], scope: lastHour });
    expect(await lineStays(lost)).toBe(false);
    expect(await mailRow(lost)).toEqual(keepsNothing);
    expect(forgotten.receipt.messages).toBe(1);
    expect(forgotten.receipt.incomplete).toEqual([]);
    expect(
      state.points.filter(
        ({ name, labels }) =>
          name === "forget.rows" && labels.kind === "mail_messages"
      )
    ).toEqual([expect.objectContaining({ value: 1 })]);
  });
});

describe("a stretch's forget and a mail whose line is still on its way (SXR15)", () => {
  it("forget the last hour with no words leaves a mail kept a moment ago whose line has not come yet, whose answer by email then goes; one kept long before with no line is emptied as before", async () => {
    const them = await person();
    const coming = await aMailOf(them, {
      subject: "Just sent",
      words: "Book a table for six.",
      at: Date.now() - 5000,
      noLineYet: true,
    });
    const neverCame = await aMailOf(them, {
      subject: "Never came",
      words: "Its line was never stored.",
      at: Date.now() - 20 * minute,
      noLineYet: true,
    });
    const forgotten = await forget(them, { about: [], scope: lastHour });
    expect(await mailRow(coming), "a mail after the ask was reached").toEqual({
      subject: "Just sent",
      replyTo: "yash@example.com",
      messageId: coming.messageId,
      references: ["<earlier@mail.example.com>"],
      closed: false,
    });
    expect(await mailRow(neverCame)).toEqual(keepsNothing);
    expect(forgotten.receipt.messages).toBe(0);
    expect(forgotten.receipt.incomplete).toEqual([]);
    // Its line comes after the forget, and the turn that takes it up answers by email as ever.
    await itsLineComes(coming, "Book a table for six.");
    expect(await answerNow(coming)).toMatchObject({
      to: "yash@example.com",
      subject: "Re: Just sent",
    });
  });
});

// SXR14: a reply of ours still held to go -------------------------------------------------------

/**
 * A reply of ours held back to go later, as a provider's wait holds one: its words on its row and,
 * a second time, in what it still owes and in its own words, which an answer by email carries
 * (EMC16).
 */
async function aHeldReply(
  who: Person,
  reply: {
    readonly words: string;
    readonly turnKey?: string | undefined;
    readonly handoff?: DeferredSend["handoff"];
    /** When its row was written, if not now. */
    readonly at?: number | undefined;
  }
) {
  const turnKey = reply.turnKey ?? `turn-${randomUUID()}`;
  const id = await reserveOutboundMessage(database, {
    conversationId: who.conversationId,
    channel: "telegram",
    idempotencyKey: `${turnKey}:reply:part-1`,
    turnKey,
    body: reply.words,
  });
  if (id === undefined) throw new Error("no reply reserved");
  await deferOutboundMessage(database, id, {
    retryAt: new Date(Date.now() + 10 * minute).toISOString(),
    firstDeferredAt: new Date().toISOString(),
    bubbles: [reply.words],
    landedIds: [],
    handoff: reply.handoff,
    ownWords: [reply.words],
  });
  if (reply.at !== undefined) {
    await database
      .update(conversationMessages)
      .set({ createdAt: new Date(reply.at) })
      .where(eq(conversationMessages.id, id));
  }
  return id;
}

/** A held reply's row now: whether it can still go, what it says, and what it would send. */
async function heldNow(id: bigint) {
  const [row] = await database
    .select({
      status: conversationMessages.status,
      body: conversationMessages.body,
      deferred: conversationMessages.deferred,
    })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, id));
  return row;
}

/** The rows of their messages the forget counted on `forget.rows`. */
function messageRowsCounted() {
  return state.points
    .filter(
      ({ name, labels }) => name === "forget.rows" && labels.kind === "messages"
    )
    .reduce((sum, { value }) => sum + value, 0);
}

/** A link whose own words, after a line break, say it: the reply's words beside it do not. */
const goaLink = {
  purpose: "browser",
  url: "https://example.com/compare",
  words: { prompt: "Side by side:\nGoa villas first", button: "Open" },
} as const;

/** Counsel's hold on everything, for as long as `run` runs. */
async function underAHold<T>(run: () => Promise<T>) {
  const [hold] = await database
    .insert(auditLegalHolds)
    .values({ reasonCode: "litigation" })
    .returning({ id: auditLegalHolds.id });
  if (!hold) throw new Error("no hold");
  try {
    return await run();
  } finally {
    await database
      .delete(auditLegalHolds)
      .where(eq(auditLegalHolds.id, hold.id));
  }
}

describe("a forget reaches a reply of ours still held to go (SXR14)", () => {
  it("forget X: a held reply that says it is dropped, never sent, and counted once with its row; one that does not say it stays held as it was", async () => {
    const them = await person();
    const goa = await aHeldReply(them, {
      words: "Your Goa flight leaves at 6.",
    });
    const cab = await aHeldReply(them, { words: "Your cab is booked for 5." });
    state.points.length = 0;
    const forgotten = await forget(them, { about: ["Goa"] });
    expect(await heldNow(goa)).toEqual({
      status: "suppressed",
      body: "Your [forgotten] flight leaves at 6.",
      deferred: null,
    });
    const kept = await heldNow(cab);
    expect(kept?.status).toBe("deferred");
    expect(kept?.body).toBe("Your cab is booked for 5.");
    expect(kept?.deferred?.bubbles).toEqual(["Your cab is booked for 5."]);
    expect(kept?.deferred?.ownWords).toEqual(["Your cab is booked for 5."]);
    expect(forgotten.receipt.messages).toBe(1);
    expect(forgotten.receipt.incomplete).toEqual([]);
    expect(messageRowsCounted()).toBe(1);
  });

  it("forget X: a held send whose own words never say it, but the link it carries does, is dropped and counted", async () => {
    const them = await person();
    const id = await aHeldReply(them, {
      words: "Here they are, side by side.",
      handoff: goaLink,
    });
    state.points.length = 0;
    const forgotten = await forget(them, { about: ["Goa"] });
    expect(await heldNow(id)).toEqual({
      status: "suppressed",
      body: "Here they are, side by side.",
      deferred: null,
    });
    expect(forgotten.receipt.messages).toBe(1);
    expect(messageRowsCounted()).toBe(1);
  });

  it("everything about X: a held send that says it goes whole, with its row", async () => {
    const them = await person();
    const id = await aHeldReply(them, {
      words: "Here they are, side by side.",
      handoff: goaLink,
    });
    const forgotten = await forget(them, {
      about: ["Goa"],
      scope: { kind: "everything_about" },
    });
    expect(await heldNow(id)).toBeUndefined();
    expect(forgotten.receipt.messages).toBe(1);
    expect(forgotten.receipt.incomplete).toEqual([]);
  });

  it("under a legal hold a held reply that says it is closed, never sent, and keeps what it holds, as the record does; the receipt counts no message", async () => {
    const them = await person();
    const id = await aHeldReply(them, {
      words: "Your Goa flight leaves at 6.",
    });
    state.points.length = 0;
    const forgotten = await underAHold(() => forget(them, { about: ["Goa"] }));
    expect(forgotten.receipt.held).toBe(true);
    expect(forgotten.receipt.messages).toBe(0);
    const row = await heldNow(id);
    expect(row?.status).toBe("suppressed");
    expect(row?.body).toBe("Your Goa flight leaves at 6.");
    expect(row?.deferred?.bubbles).toEqual(["Your Goa flight leaves at 6."]);
    expect(messageRowsCounted()).toBe(1);
  });

  it("forget what they said about X in the last hour: a held send whose words say it goes with the stretch, the asking turn's own that says it is dropped and its row stays, and one that does not say it stays held", async () => {
    const them = await person();
    const asking = `turn-${randomUUID()}`;
    const says = await aHeldReply(them, {
      words: "Here they are, side by side.",
      handoff: goaLink,
      at: Date.now() - 20 * minute,
    });
    const own = await aHeldReply(them, {
      words: "Forgetting what you said about Goa.",
      turnKey: asking,
    });
    const other = await aHeldReply(them, {
      words: "Your cab is booked for 5.",
      at: Date.now() - 10 * minute,
    });
    const forgotten = await forget(
      them,
      { about: ["Goa"], scope: lastHour },
      asking
    );
    expect(await heldNow(says)).toBeUndefined();
    expect(await heldNow(own)).toEqual({
      status: "suppressed",
      body: "Forgetting what you said about Goa.",
      deferred: null,
    });
    expect(await heldNow(other)).toMatchObject({ status: "deferred" });
    expect(forgotten.receipt.messages).toBe(2);
    expect(forgotten.receipt.incomplete).toEqual([]);
  });

  it("under a legal hold, forget the last hour closes what of it is still held to go, keeping its words, but not the asking turn's own or one from before", async () => {
    const them = await person();
    const asking = `turn-${randomUUID()}`;
    const inIt = await aHeldReply(them, {
      words: "Your cab is booked for 5.",
      at: Date.now() - 20 * minute,
    });
    const own = await aHeldReply(them, { words: "One sec.", turnKey: asking });
    const before = await aHeldReply(them, {
      words: "From before the stretch.",
      at: Date.now() - 3 * 60 * minute,
    });
    state.points.length = 0;
    const forgotten = await underAHold(() =>
      forget(them, { about: [], scope: lastHour }, asking)
    );
    expect(forgotten.receipt.held).toBe(true);
    expect(forgotten.receipt.messages).toBe(0);
    expect(forgotten.receipt.incomplete).toEqual([]);
    const row = await heldNow(inIt);
    expect(row?.status).toBe("suppressed");
    expect(row?.body).toBe("Your cab is booked for 5.");
    expect(row?.deferred?.bubbles).toEqual(["Your cab is booked for 5."]);
    expect((await heldNow(own))?.status).toBe("deferred");
    expect((await heldNow(before))?.status).toBe("deferred");
    expect(messageRowsCounted()).toBe(1);
  });
});
