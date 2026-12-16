/**
 * Whether more fits in a person's workspace (decision HX171): bytes, files and long jobs at once,
 * per plan, by how far their market has opened (`workspaceQuotaFor`). A quota protects the cell's
 * bucket and runner, so it holds at every status, `internal` included, with the founders' own
 * larger numbers. Nobody is on a paid plan until billing exists (BK13), so everyone is on free.
 * Unknown means no: a market with no status here has no workspace.
 */
import type { NotKeptWhy } from "@core/turn/not-kept";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import {
  quotaRoom,
  quotaWords,
  workspaceQuotaFor,
} from "@core/compute/workspace";
import type { QuotaRoom, WorkspaceQuota } from "@core/compute/workspace";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { personOfConversation } from "@db/services/workspace";
import { countsOf } from "./metrics";
import { ownerOf, readWorkspace } from "./places";
import type { WorkspaceOwner } from "./places";

/** A person's quota where they are, or undefined where their market keeps no workspace. */
async function quotaOf(market: string): Promise<WorkspaceQuota | undefined> {
  const { plane } = await productionComposition.source.effective();
  const entry = ownEntry(plane.markets, market);
  return entry === undefined
    ? undefined
    : workspaceQuotaFor({ status: entry.status, plan: "free" });
}

/** Whether something more fits, and the fixed words to say when it does not. */
export async function workspaceRoom(input: {
  readonly owner: WorkspaceOwner;
  readonly store: Pick<
    BlobPort,
    "get" | "put" | "list" | "delete" | "deletePrefix"
  >;
  readonly ctl: Ctl;
  readonly adding: {
    readonly bytes?: number;
    readonly files?: number;
    readonly jobs?: number;
  };
  readonly quota?: WorkspaceQuota | undefined;
}): Promise<
  QuotaRoom & {
    readonly words?: string | undefined;
    /** Why it does not fit, as the turn's note says it from its own seeds (PRG210). */
    readonly why?: NotKeptWhy | undefined;
  }
> {
  const quota = input.quota ?? (await quotaOf(input.owner.market));
  if (!quota)
    return {
      fits: false,
      over: "files",
      words: "There is no workspace where they are.",
      why: { over: "none" },
    };
  const { entries } = await readWorkspace(input);
  const counts = countsOf(entries);
  // A project's copy holds all of its folders, so it counts once whatever folders it lists.
  const projects = new Map<string, number>();
  for (const entry of entries) {
    if (entry.place === "projects")
      projects.set(entry.projectId, entry.projectBytes);
  }
  const usage = {
    bytes:
      counts.bytes.in +
      counts.bytes.out +
      [...projects.values()].reduce((sum, bytes) => sum + bytes, 0),
    files: entries.length,
    jobsRunning: counts.jobsRunning,
  };
  const room = quotaRoom(quota, usage, input.adding);
  return room.fits
    ? room
    : {
        ...room,
        words: quotaWords(room.over, quota),
        why: { over: room.over, quota },
      };
}

/**
 * Whether what came in on a conversation fits in its person's workspace: the intake's question,
 * asked from the conversation alone, before their files are kept (HX171). A conversation nobody
 * owns has no workspace to keep them in.
 */
export async function roomOnConversation(input: {
  readonly conversationId: string;
  readonly store: Parameters<typeof workspaceRoom>[0]["store"];
  readonly ctl: Ctl;
  readonly adding: Parameters<typeof workspaceRoom>[0]["adding"];
}) {
  const person = await personOfConversation(db, input.conversationId);
  if (person === undefined) {
    return {
      fits: false as const,
      over: "files" as const,
      words: "There is no workspace where they are.",
      why: { over: "none" as const },
    };
  }
  return workspaceRoom({
    owner: await ownerOf({
      userId: person.userId,
      market: person.market,
      conversationId: input.conversationId,
    }),
    store: input.store,
    ctl: input.ctl,
    adding: input.adding,
  });
}
