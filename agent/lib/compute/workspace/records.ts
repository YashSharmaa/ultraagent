/**
 * The `jobs/` place of a person's workspace (decision HX165): one small record per long job, in
 * the cell's bucket under its conversation's keyed prefix, so its state outlives the machine it ran
 * on. A record holds codes, numbers and times only: which job, which of its folders, how it stands,
 * how far it said it got as numbers, and when its project was last saved while it ran. Never a
 * command, a path the person chose, or a word the job printed.
 *
 * Its days are the workspace's: 7 after it last changed, then the reaper removes it, and "forget",
 * "delete everything" and a hold read the same prefix (`workspacePrefixesOf`).
 */
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { jobRecordStates } from "@core/compute/workspace";
import type { JobRecordState } from "@core/compute/workspace";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { subjectHash } from "@shared/identity/subject-hash";
import { jobsPrefixOf } from "../snapshot";

const jobFolderPattern = /^\.jobs\/[a-z0-9][a-z0-9-]{0,63}$/u;

const jobRecordSchema = z.object({
  v: z.literal(1),
  taskId: formats.uuid(),
  rootId: formats.uuid(),
  /** Under `/workspace`, as `run_job` named it from its call. */
  folder: z.string().regex(jobFolderPattern),
  state: z.enum(jobRecordStates),
  startedAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().optional(),
  exitCode: z.number().int().optional(),
  progress: z
    .object({
      done: z.number().int().nonnegative().optional(),
      total: z.number().int().positive().optional(),
      percent: z.number().int().min(0).max(100).optional(),
    })
    .optional(),
  /** When its card was last moved with its progress, so it moves at least once a minute. */
  placedAt: z.number().int().nonnegative().optional(),
  /** When its project was last saved while it ran (HX165). */
  checkpointAt: z.number().int().nonnegative().optional(),
  /** How many of the job's changes it has been handed. */
  changesSeen: z.number().int().nonnegative(),
  /** How many times a machine of it picked it up again. */
  resumes: z.number().int().nonnegative().default(0),
  /** When its dated line went: a job that lost its machine is told until when it can go on. */
  noticedAt: z.number().int().nonnegative().optional(),
});
export type JobRecord = z.infer<typeof jobRecordSchema>;

type Store = Pick<BlobPort, "get" | "put" | "list">;

export function isJobFolder(folder: string) {
  return jobFolderPattern.test(folder);
}

/** A record's key: the conversation's prefix and a keyed hash of its job and folder. */
export function jobRecordKey(input: {
  readonly conversationId: string;
  readonly taskId: string;
  readonly folder: string;
}) {
  return `${jobsPrefixOf(input.conversationId)}/r-${subjectHash("job-record", `${input.taskId}:${input.folder}`).slice(0, 32)}`;
}

export async function readJobRecord(
  store: Pick<Store, "get">,
  key: string,
  ctl: Ctl
) {
  const bytes = await store.get(key, ctl);
  if (bytes === undefined) return undefined;
  try {
    return jobRecordSchema.safeParse(
      JSON.parse(new TextDecoder().decode(bytes))
    ).data;
  } catch {
    return undefined;
  }
}

export async function writeJobRecord(
  store: Pick<Store, "put">,
  key: string,
  record: JobRecord,
  ctl: Ctl
) {
  await store.put(
    key,
    new TextEncoder().encode(JSON.stringify(jobRecordSchema.parse(record))),
    { mediaType: "application/json" },
    ctl
  );
}

/** Every record a conversation's long jobs left, with when each was last written. */
export async function listJobRecords(
  store: Store,
  conversationId: string,
  ctl: Ctl
) {
  const entries = await store.list(jobsPrefixOf(conversationId), ctl);
  const records = await Promise.all(
    entries
      .filter((entry) =>
        entry.key.slice(entry.key.lastIndexOf("/") + 1).startsWith("r-")
      )
      .map(async (entry) => {
        const record = await readJobRecord(store, entry.key, ctl);
        return record === undefined
          ? undefined
          : { key: entry.key, record, modifiedAt: entry.modifiedAt };
      })
  );
  return records.flatMap((found) => (found ? [found] : []));
}

/**
 * How far each of these jobs' long jobs had got, by the job's own id or its root's, from the
 * records the watch keeps: "340 of 1000" or "42%". Numbers only, never a word a job wrote (XH9).
 */
export async function progressOfJobs(
  store: Store,
  conversationId: string,
  taskIds: readonly string[],
  ctl: Ctl
) {
  const wanted = new Set(taskIds);
  const got = new Map<string, string>();
  for (const { record } of await listJobRecords(store, conversationId, ctl)) {
    const { done, total, percent } = record.progress ?? {};
    const said =
      done !== undefined && total !== undefined
        ? `${String(done)} of ${String(total)}`
        : percent === undefined
          ? undefined
          : `${String(percent)}%`;
    if (said === undefined) continue;
    for (const id of [record.taskId, record.rootId]) {
      if (wanted.has(id)) got.set(id, said);
    }
  }
  return got;
}

/** Whether a record's job is still going, or could go on from where it got to. */
export function isLive(state: JobRecordState) {
  return state === "running" || state === "lost";
}
