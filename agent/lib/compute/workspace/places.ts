/**
 * A person's workspace, read whole (decisions HX160 to HX164): every file of theirs we hold in one
 * market's cell, across every channel of theirs, in four places, from the stores that already hold
 * them. Nothing here is a copy: `in/` is the kept originals (HX14), `out/` the made files and their
 * versions (HX17), `projects/` the code jobs' working folders in their shared project (HX61,
 * HX162), and `jobs/` the long jobs' records (HX165).
 *
 * Every entry has a ref (`ws_` and a keyed hash of where it lives), and every lookup by ref goes
 * through the workspace of the person our code says it is for, so another person's ref finds
 * nothing. A group's conversation is never part of anyone's workspace: a job there sees that
 * conversation's own files only.
 *
 * Using an entry starts its 7 days again (HX161): a kept original's manifest is written onto
 * itself, so its folder's newest write is the use the reaper reads; a made file's row is kept
 * longer; a project's use is recorded on it.
 */
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import {
  keptUntilOf,
  kindOfFormat,
  matchesFind,
  projectFolderName,
  workspaceLimits,
  workspaceRefOf,
} from "@core/compute/workspace";
import type {
  JobProgress,
  WorkspaceFind,
  WorkspaceKind,
  WorkspacePlace,
} from "@core/compute/workspace";
import { db } from "@db";
import { touchProject } from "@db/services/compute-projects";
import {
  codeJobsOfProjects,
  directConversationsOf,
  keepMadeFileUntil,
  personOfConversation,
  projectsOfConversations,
} from "@db/services/workspace";
import { subjectHash } from "@shared/identity/subject-hash";
import { listOriginals, originalsPrefixOf } from "@agent/lib/media/originals";
import type { KeptOriginal } from "@agent/lib/media/originals";
import { logFailure } from "@agent/lib/messaging/trace";
import { versionsAcross } from "../versions";
import { listJobRecords } from "./records";
import type { JobRecord } from "./records";

const dayMs = 86_400_000;

type Store = Pick<BlobPort, "get" | "put" | "list" | "delete" | "deletePrefix">;

interface EntryBase {
  readonly ref: string;
  readonly place: WorkspacePlace;
  readonly kind: WorkspaceKind;
  /** Ours for a kept original, the made file's own, a project folder's, or a long job's. */
  readonly name: string;
  readonly bytes: number;
  /** When it came into the workspace, epoch ms. */
  readonly createdAt: number;
  readonly lastUsedAt: number;
  readonly keptUntil: number;
  /** The conversation it came through, and so which of their channels. */
  readonly conversationId: string;
  readonly channel: string;
}

export type WorkspaceEntry =
  | (EntryBase & {
      readonly place: "in";
      readonly original: KeptOriginal;
    })
  | (EntryBase & {
      readonly place: "out";
      readonly madeId: string;
      readonly blobKey: string;
      readonly mediaType: string;
      readonly version: number;
      readonly of: number;
    })
  | (EntryBase & {
      readonly place: "projects";
      readonly projectId: string;
      readonly taskId: string;
      /** The project's newest copy, all of its folders together. */
      readonly projectBytes: number;
    })
  | (EntryBase & {
      readonly place: "jobs";
      readonly recordKey: string;
      readonly state: JobRecord["state"];
      readonly progress?: JobProgress | undefined;
      readonly taskId: string;
    });

/** Whose workspace, and where: our own rows' answer, never a model's. */
export interface WorkspaceOwner {
  readonly userId: string;
  readonly market: string;
  /** For a job in a group's conversation: that conversation alone. */
  readonly onlyConversationId?: string | undefined;
}

function refFor(place: WorkspacePlace, source: string) {
  return workspaceRefOf(subjectHash("workspace-ref", `${place}:${source}`));
}

/** Their conversations this workspace reads, oldest first, with each one's channel. */
async function conversationsOf(owner: WorkspaceOwner) {
  if (owner.onlyConversationId !== undefined) {
    const person = await personOfConversation(db, owner.onlyConversationId);
    return person && person.userId === owner.userId
      ? [{ id: owner.onlyConversationId, channel: "", createdAt: new Date(0) }]
      : [];
  }
  return directConversationsOf(db, owner);
}

/**
 * When each kept original was last used: its manifest's last write, which a use makes and nothing
 * else does (`touchEntry`). The reaper reads the same (`usesOf` in `retention.ts`).
 */
async function folderUses(store: Store, conversationId: string, ctl: Ctl) {
  return lastUsesIn(await store.list(originalsPrefixOf(conversationId), ctl));
}

/**
 * Each originals folder's last use, from a listing: its manifest's write, or for a link's upload
 * still arriving, its newest part. Refreshing a file's bytes against the bucket's rule rewrites
 * only its bytes, so it never reads as a use and never keeps a file on by itself.
 */
export function lastUsesIn(
  entries: readonly { readonly key: string; readonly modifiedAt: number }[]
) {
  const manifests = new Map<string, number>();
  const newest = new Map<string, number>();
  for (const entry of entries) {
    const slash = entry.key.lastIndexOf("/");
    const folder = entry.key.slice(0, slash);
    newest.set(folder, Math.max(newest.get(folder) ?? 0, entry.modifiedAt));
    if (entry.key.slice(slash + 1) === "m")
      manifests.set(folder, entry.modifiedAt);
  }
  return new Map(
    [...newest].map(([folder, at]) => [folder, manifests.get(folder) ?? at])
  );
}

async function inEntries(
  store: Store,
  conversation: { readonly id: string; readonly channel: string },
  ctl: Ctl,
  now: number
): Promise<WorkspaceEntry[]> {
  const [uses, kept] = await Promise.all([
    folderUses(store, conversation.id, ctl),
    // Every manifest whatever its arrival: a use is recorded, but a file they sent is kept 7 days
    // from its arrival at most, as the published schedule says (cold audit 111).
    listOriginals(conversation.id, store, ctl, 0),
  ]);
  return kept.flatMap((original): WorkspaceEntry[] => {
    const lastUsedAt = Math.max(
      original.keptAt,
      uses.get(original.folder) ?? 0
    );
    const keptUntil = Math.min(
      keptUntilOf(lastUsedAt),
      keptUntilOf(original.keptAt)
    );
    if (keptUntil <= now) return [];
    return [
      {
        ref: refFor("in", original.folder),
        place: "in",
        kind: original.kind,
        name: original.name,
        bytes: original.bytes,
        createdAt: original.keptAt,
        lastUsedAt,
        keptUntil,
        conversationId: conversation.id,
        channel: conversation.channel,
        original,
      },
    ];
  });
}

async function outEntries(
  owner: WorkspaceOwner,
  conversations: readonly { readonly id: string; readonly channel: string }[],
  now: number
): Promise<WorkspaceEntry[]> {
  const channels = new Map(conversations.map((one) => [one.id, one.channel]));
  const versions = await versionsAcross(
    { userId: owner.userId, conversationIds: [...channels.keys()] },
    new Date(now)
  );
  return versions.map(({ version, conversationId, blobKey }) => ({
    ref: refFor("out", version.id),
    place: "out" as const,
    kind: kindOfFormat(version.format, version.mediaType),
    name: version.name,
    bytes: version.bytes,
    createdAt: version.madeAt,
    // A use keeps it 7 days from then, so its row's end says when it was last used.
    lastUsedAt: Math.max(
      version.madeAt,
      version.keptUntil - workspaceLimits.keptDays * dayMs
    ),
    keptUntil: version.keptUntil,
    conversationId,
    channel: channels.get(conversationId) ?? "",
    madeId: version.id,
    blobKey,
    mediaType: version.mediaType,
    version: version.version,
    of: version.of,
  }));
}

async function projectEntries(
  conversations: readonly { readonly id: string; readonly channel: string }[],
  now: number
): Promise<WorkspaceEntry[]> {
  const channels = new Map(conversations.map((one) => [one.id, one.channel]));
  const projects = (
    await projectsOfConversations(db, [...channels.keys()])
  ).filter((project) => !project.quarantined);
  const byId = new Map(projects.map((project) => [project.id, project]));
  const jobs = await codeJobsOfProjects(db, {
    projectIds: projects.map((project) => project.id),
    limit: 200,
  });
  return jobs.flatMap((job): WorkspaceEntry[] => {
    const project =
      job.projectId === null ? undefined : byId.get(job.projectId);
    if (!project) return [];
    const keptUntil = keptUntilOf(project.lastUsedAt.getTime());
    if (keptUntil <= now) return [];
    return [
      {
        ref: refFor("projects", job.taskId),
        place: "projects",
        kind: "folder",
        name: projectFolderName(job.label, job.taskId),
        bytes: 0,
        createdAt: job.startedAt.getTime(),
        lastUsedAt: (job.endedAt ?? job.startedAt).getTime(),
        keptUntil,
        conversationId: job.conversationId,
        channel: channels.get(job.conversationId) ?? "",
        projectId: project.id,
        taskId: job.taskId,
        projectBytes: project.headBytes ?? 0,
      },
    ];
  });
}

async function jobEntries(
  store: Store,
  conversation: { readonly id: string; readonly channel: string },
  ctl: Ctl,
  now: number
): Promise<WorkspaceEntry[]> {
  const records = await listJobRecords(store, conversation.id, ctl);
  return records.flatMap(({ key, record }): WorkspaceEntry[] => {
    const keptUntil = keptUntilOf(record.updatedAt);
    if (keptUntil <= now) return [];
    return [
      {
        ref: refFor("jobs", key),
        place: "jobs",
        kind: "job",
        name: record.folder.slice(record.folder.indexOf("/") + 1),
        bytes: 0,
        createdAt: record.startedAt,
        lastUsedAt: record.updatedAt,
        keptUntil,
        conversationId: conversation.id,
        channel: conversation.channel,
        recordKey: key,
        state: record.state,
        progress: record.progress,
        taskId: record.taskId,
      },
    ];
  });
}

/**
 * Everything in a person's workspace still kept, newest first. A store or a part that cannot be
 * read costs that part of the listing, never the rest, and says so in `incomplete`.
 */
export async function readWorkspace(input: {
  readonly owner: WorkspaceOwner;
  readonly store: Store;
  readonly ctl: Ctl;
  readonly now?: number | undefined;
}) {
  const now = input.now ?? Date.now();
  const conversations = await conversationsOf(input.owner);
  const incomplete: WorkspacePlace[] = [];
  const quietly = async (
    place: WorkspacePlace,
    read: () => Promise<WorkspaceEntry[]>
  ) => {
    try {
      return await read();
    } catch (cause) {
      logFailure("workspace read", cause);
      incomplete.push(place);
      return [];
    }
  };
  const parts = await Promise.all([
    quietly("in", async () =>
      (
        await Promise.all(
          conversations.map((conversation) =>
            inEntries(input.store, conversation, input.ctl, now)
          )
        )
      ).flat()
    ),
    quietly("out", () => outEntries(input.owner, conversations, now)),
    quietly("projects", () => projectEntries(conversations, now)),
    quietly("jobs", async () =>
      (
        await Promise.all(
          conversations.map((conversation) =>
            jobEntries(input.store, conversation, input.ctl, now)
          )
        )
      ).flat()
    ),
  ]);
  const entries = parts
    .flat()
    .toSorted((left, right) => right.createdAt - left.createdAt);
  return {
    entries,
    conversationIds: conversations.map(({ id }) => id),
    incomplete: [...new Set(incomplete)],
  };
}

/** The entries a find asks for, newest first, read in their own time zone. */
export function findIn(
  entries: readonly WorkspaceEntry[],
  find: WorkspaceFind,
  timeZone?: string
) {
  return entries.filter((entry) => matchesFind(entry, find, timeZone));
}

/** One entry by its ref, in this person's workspace only. */
export async function entryByRef(input: {
  readonly owner: WorkspaceOwner;
  readonly ref: string;
  readonly store: Store;
  readonly ctl: Ctl;
  readonly now?: number | undefined;
}) {
  const wanted = input.ref.trim().toLowerCase();
  const { entries } = await readWorkspace(input);
  return entries.find((entry) => entry.ref === wanted);
}

/** One kept original by the name a list gave it, in this person's workspace only. */
export async function originalByName(input: {
  readonly owner: WorkspaceOwner;
  readonly name: string;
  readonly store: Store;
  readonly ctl: Ctl;
  readonly now?: number | undefined;
}) {
  const wanted = input.name.trim().toLowerCase();
  const { entries } = await readWorkspace(input);
  return entries.find(
    (entry): entry is Extract<WorkspaceEntry, { place: "in" }> =>
      entry.place === "in" && entry.name === wanted
  );
}

/**
 * Using an entry starts its 7 days again (HX161). A store that cannot be written costs only the
 * longer keeping, never the use.
 */
export async function touchEntry(
  entry: WorkspaceEntry,
  owner: WorkspaceOwner,
  store: Pick<BlobPort, "get" | "put">,
  ctl: Ctl,
  now = Date.now()
) {
  try {
    if (entry.place === "in") {
      // The manifest written onto itself, so its folder's newest write is this use.
      const key = `${entry.original.folder}/m`;
      const manifest = await store.get(key, ctl);
      if (manifest !== undefined) {
        await store.put(key, manifest, { mediaType: "application/json" }, ctl);
      }
      return;
    }
    if (entry.place === "out") {
      await keepMadeFileUntil(db, {
        id: entry.madeId,
        userId: owner.userId,
        until: new Date(keptUntilOf(now)),
        now: new Date(now),
      });
      return;
    }
    if (entry.place === "projects") {
      await touchProject(db, { projectId: entry.projectId, at: now });
    }
  } catch (cause) {
    logFailure("workspace touch", cause);
  }
}

/** The owner a turn or a job works for, from our own rows: a group's conversation is its own. */
export async function ownerOf(input: {
  readonly userId: string;
  readonly market: string;
  readonly conversationId: string;
}): Promise<WorkspaceOwner> {
  const person = await personOfConversation(db, input.conversationId);
  return person?.inGroup === true
    ? {
        userId: input.userId,
        market: input.market,
        onlyConversationId: input.conversationId,
      }
    : { userId: input.userId, market: input.market };
}
