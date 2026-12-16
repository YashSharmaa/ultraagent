/**
 * A conversation's project on real SQL (decisions HX22, HX24, HX61 to HX64): a key pair of its
 * own, sealed, opened only for a restore and shredded on forget; the compare-and-swap that makes
 * a racing write-back a branch and an empty machine's copy wait for a yes; `continues`, which
 * reaches only the same conversation's jobs; a machine claimed once; and one reaper per cell.
 * Made-up conversations and jobs only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { backgroundTasks } from "@db/schema/tasks";
import type { CommitOutcome } from "@db/services/compute-projects";
import {
  adoptBranch,
  commitSnapshot,
  conversationsOfCodeJobsAbout,
  forgetProjects,
  identityForRestore,
  machinesOfConversations,
  noteMachineClaimed,
  noteMachineEnded,
  openProject,
  quarantineProject,
  readProject,
  snapshotsPastKeeping,
  startJob,
  finishJob,
  noteContinues,
  takeReaperLease,
  claimExpiryPass,
} from "@db/services/compute-projects";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { isAgeRecipient, secretKeyOfIdentity } from "@core/compute/age-keys";
import { applyTreeSchema } from "../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const now = Date.UTC(2026, 10, 10, 12);

beforeAll(async () => {
  await applyTreeSchema(client, database);
});

let people = 0;
async function conversation() {
  people += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: `compute-${String(people)}`,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `compute-${String(people)}@example.invalid`,
  });
  const id = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `chat-${String(people)}`,
    userId: identity.userId,
    market: "in",
  });
  return { id, userId: identity.userId };
}

async function task(conversationId: string, userId: string) {
  const [row] = await database
    .insert(backgroundTasks)
    .values({
      conversationId,
      userId,
      market: "in",
      channel: "telegram",
      subjectHash: "s".repeat(32),
      rootId: "00000000-0000-4000-8000-000000000000",
      kind: "code",
      label: "a chart",
      request: "made-up request",
      assignment: "made-up assignment",
      stepLimit: 10,
      budgetMicros: 100_000,
      traceId: "0".repeat(32),
      deadlineAt: new Date(now + 3_600_000),
    })
    .returning({ id: backgroundTasks.id });
  if (!row) throw new Error("no task");
  return row.id;
}

const ref = (n: number) => n.toString(16).padStart(32, "0");

describe("a conversation's project", () => {
  it("is made once, with a key pair whose private half is sealed and opens only for a restore", async () => {
    const chat = await conversation();
    const [first, second] = await Promise.all([
      openProject(database, {
        conversationId: chat.id,
        ref: ref(1),
        market: "in",
        now,
      }),
      openProject(database, {
        conversationId: chat.id,
        ref: ref(1),
        market: "in",
        now,
      }),
    ]);
    expect(first.id).toBe(second.id);
    expect(isAgeRecipient(first.recipient)).toBe(true);
    // Sealed at rest: the stored value is not the key.
    expect(first.sealedIdentity).toMatch(/^v1\./u);
    expect(first.sealedIdentity).not.toContain("AGE-SECRET-KEY");
    const identity = await identityForRestore(database, first.id);
    expect(identity && secretKeyOfIdentity(identity)).toHaveLength(32);
  });

  it("refuses a restore key once quarantined, and forgets by shredding the key with the rows", async () => {
    const chat = await conversation();
    const project = await openProject(database, {
      conversationId: chat.id,
      ref: ref(2),
      market: "in",
      now,
    });
    await quarantineProject(database, { projectId: project.id, at: now });
    expect(await identityForRestore(database, project.id)).toBeUndefined();
    expect(await forgetProjects(database, [project.id])).toBe(1);
    expect(await readProject(database, chat.id)).toBeUndefined();
  });
});

describe("writing a copy back", () => {
  it("moves the line only from the copy a machine started from; a racing one becomes a branch", async () => {
    const chat = await conversation();
    const project = await openProject(database, {
      conversationId: chat.id,
      ref: ref(3),
      market: "in",
      now,
    });
    const first = await commitSnapshot(database, {
      projectId: project.id,
      baseSnapshotId: null,
      generation: 1,
      objectKey: "compute/a/g1-x",
      bytes: 10,
      unsynced: false,
      at: now,
    });
    expect(first).toMatchObject({ kind: "head", generation: 1 });
    // Two jobs started from generation 1; the first to write wins, the second keeps its own branch.
    const base = first.snapshotId;
    const a = await commitSnapshot(database, {
      projectId: project.id,
      baseSnapshotId: base,
      generation: 2,
      objectKey: "compute/a/g2-a",
      bytes: 11,
      unsynced: false,
      at: now + 1,
    });
    const b = await commitSnapshot(database, {
      projectId: project.id,
      baseSnapshotId: base,
      generation: 2,
      objectKey: "compute/a/g2-b",
      bytes: 12,
      unsynced: false,
      at: now + 2,
    });
    expect(a).toMatchObject({ kind: "head", generation: 2 });
    expect(b.kind).toBe("branch");
    expect(b.kind === "branch" && b.branch).toMatch(/^branch-2-[0-9a-f]{8}$/u);
    const after = await readProject(database, chat.id);
    expect(after?.headSnapshotId).toBe(a.snapshotId);

    // Saying yes to the branch moves the line to it, without renumbering its sealed bytes.
    const adopted = await adoptBranch(database, {
      snapshotId: b.snapshotId,
      at: now + 3,
    });
    expect(adopted).toMatchObject({
      kind: "head",
      generation: 2,
      snapshotId: b.snapshotId,
    });
  });

  it("holds an empty machine's copy until the person says yes, and never writes it over their work", async () => {
    const chat = await conversation();
    const project = await openProject(database, {
      conversationId: chat.id,
      ref: ref(4),
      market: "in",
      now,
    });
    const good = await commitSnapshot(database, {
      projectId: project.id,
      baseSnapshotId: null,
      generation: 1,
      objectKey: "compute/b/g1",
      bytes: 10,
      unsynced: false,
      at: now,
    });
    const empty = await commitSnapshot(database, {
      projectId: project.id,
      baseSnapshotId: good.snapshotId,
      generation: 2,
      objectKey: "compute/b/g2-empty",
      bytes: 1,
      unsynced: true,
      at: now + 1,
    });
    expect(empty.kind).toBe("held");
    expect((await readProject(database, chat.id))?.headSnapshotId).toBe(
      good.snapshotId
    );
    const yes = await commitSnapshot(database, {
      projectId: project.id,
      baseSnapshotId: good.snapshotId,
      generation: 2,
      objectKey: "compute/b/g2-yes",
      bytes: 1,
      unsynced: true,
      approved: true,
      at: now + 2,
    });
    expect(yes.kind).toBe("head");
  });

  it("keeps the line's newest two and the head, and a branch for its days", async () => {
    const chat = await conversation();
    const project = await openProject(database, {
      conversationId: chat.id,
      ref: ref(5),
      market: "in",
      now,
    });
    let base: string | null = null;
    for (let generation = 1; generation <= 4; generation += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each copy builds on the one before.
      const out: CommitOutcome = await commitSnapshot(database, {
        projectId: project.id,
        baseSnapshotId: base,
        generation,
        objectKey: `compute/c/g${String(generation)}`,
        bytes: generation,
        unsynced: false,
        at: now + generation * 1000,
      });
      base = out.snapshotId;
    }
    const old = await snapshotsPastKeeping(database, {
      projectId: project.id,
      branchesBefore: now,
    });
    expect(
      old
        .map((row) => row.objectKey)
        .toSorted((left, right) => left.localeCompare(right))
    ).toEqual(["compute/c/g1", "compute/c/g2"]);
  });
});

describe("a job that continues another", () => {
  it("starts from what the earlier job left, and only an earlier job of the same conversation", async () => {
    const chat = await conversation();
    const other = await conversation();
    const project = await openProject(database, {
      conversationId: chat.id,
      ref: ref(6),
      market: "in",
      now,
    });
    const first = await task(chat.id, chat.userId);
    await startJob(database, {
      taskId: first,
      conversationId: chat.id,
      projectId: project.id,
      at: now,
    });
    const saved = await commitSnapshot(database, {
      projectId: project.id,
      baseSnapshotId: null,
      generation: 1,
      objectKey: "compute/d/g1",
      bytes: 3,
      taskId: first,
      unsynced: false,
      at: now + 1,
    });
    await finishJob(database, {
      taskId: first,
      resultSnapshotId: saved.snapshotId,
      at: now + 2,
    });

    const second = await task(chat.id, chat.userId);
    // start_task records the link before any machine exists.
    await noteContinues(database, {
      taskId: second,
      conversationId: chat.id,
      continues: first,
      at: now + 3,
    });
    const started = await startJob(database, {
      taskId: second,
      conversationId: chat.id,
      projectId: project.id,
      at: now + 3,
    });
    expect(started.base?.id).toBe(saved.snapshotId);
    expect(started.job?.continuesTaskId).toBe(first);
    // A second machine of the same job, after the first saved, goes on from what it saved.
    const mine = await commitSnapshot(database, {
      projectId: project.id,
      baseSnapshotId: saved.snapshotId,
      generation: 2,
      objectKey: "compute/d/g2",
      bytes: 4,
      taskId: second,
      unsynced: false,
      at: now + 4,
    });
    await finishJob(database, {
      taskId: second,
      resultSnapshotId: mine.snapshotId,
      at: now + 5,
    });
    const again = await startJob(database, {
      taskId: second,
      conversationId: chat.id,
      projectId: project.id,
      at: now + 6,
    });
    expect(again.base?.id).toBe(mine.snapshotId);

    const elsewhere = await task(other.id, other.userId);
    const theirs = await openProject(database, {
      conversationId: other.id,
      ref: ref(7),
      market: "in",
      now,
    });
    await expect(
      noteContinues(database, {
        taskId: elsewhere,
        conversationId: other.id,
        continues: first,
        at: now,
      })
    ).rejects.toMatchObject({ code: "compute.continues_refused" });
    await expect(
      startJob(database, {
        taskId: elsewhere,
        conversationId: other.id,
        projectId: theirs.id,
        continues: first,
        at: now,
      })
    ).rejects.toMatchObject({ code: "compute.continues_refused" });
  });
});

describe("a machine", () => {
  it("is claimed once: an ended name is never claimed again", async () => {
    const chat = await conversation();
    const name = "a".repeat(32);
    const claim = {
      name,
      adapter: "compute-pod",
      market: "in",
      conversationId: chat.id,
      deadlineAt: now + 60_000,
      at: now,
    };
    await noteMachineClaimed(database, claim);
    await noteMachineClaimed(database, claim);
    expect(await machinesOfConversations(database, [chat.id])).toHaveLength(1);
    expect(
      await noteMachineEnded(database, {
        name,
        reason: "job_ended",
        at: now + 1,
      })
    ).toBe(true);
    expect(
      await noteMachineEnded(database, { name, reason: "orphan", at: now + 2 })
    ).toBe(false);
    await expect(noteMachineClaimed(database, claim)).rejects.toMatchObject({
      code: "compute.reclaimed",
    });
    expect(await machinesOfConversations(database, [chat.id])).toHaveLength(0);
  });
});

describe("the reaper's lease", () => {
  it("lets one holder sweep a cell at a time, and the hourly pass run once", async () => {
    const lease = { cell: "in-1", now, leaseMs: 90_000 };
    expect(
      await takeReaperLease(database, { ...lease, holder: "agent-1" })
    ).toBe(true);
    expect(
      await takeReaperLease(database, { ...lease, holder: "agent-2" })
    ).toBe(false);
    expect(
      await takeReaperLease(database, { ...lease, holder: "agent-1" })
    ).toBe(true);
    // A holder that died: its lease runs out and another takes the cell.
    expect(
      await takeReaperLease(database, {
        ...lease,
        now: now + 91_000,
        holder: "agent-2",
      })
    ).toBe(true);
    expect(
      await claimExpiryPass(database, {
        cell: "in-1",
        holder: "agent-2",
        now: now + 91_000,
        everyMs: 3_600_000,
      })
    ).toBe(true);
    expect(
      await claimExpiryPass(database, {
        cell: "in-1",
        holder: "agent-2",
        now: now + 92_000,
        everyMs: 3_600_000,
      })
    ).toBe(false);
  });
});

describe("a forget by words", () => {
  it("finds the conversations whose code jobs were about it, and only theirs", async () => {
    const chat = await conversation();
    const project = await openProject(database, {
      conversationId: chat.id,
      ref: ref(9),
      market: "in",
      now,
    });
    const job = await task(chat.id, chat.userId);
    await startJob(database, {
      taskId: job,
      conversationId: chat.id,
      projectId: project.id,
      at: now,
    });
    // The made-up task's label is "a chart"; a wildcard in the words matches nothing more.
    expect(
      await conversationsOfCodeJobsAbout(database, {
        userId: chat.userId,
        terms: ["chart"],
      })
    ).toEqual([chat.id]);
    expect(
      await conversationsOfCodeJobsAbout(database, {
        userId: chat.userId,
        terms: ["%"],
      })
    ).toEqual([]);
    expect(
      await conversationsOfCodeJobsAbout(database, {
        userId: "someone-else",
        terms: ["chart"],
      })
    ).toEqual([]);
  });
});
