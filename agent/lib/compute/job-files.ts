/**
 * The record of which of their kept files each code job received (decision SF19): one row per job
 * and file, by the file's keyed folder and the time it first reached the job, written by our code
 * before a byte of the file reaches the job's machine or its evidence. A forget of a file then
 * stops, ends and cleans exactly the jobs the record links to it (`forgetJobsHolding` in
 * `snapshot.ts`), and no job it does not link.
 *
 * Every way in writes here first, and goes in only once the row is written (fail closed):
 *
 * - **At the job's start**, the words of the files `theirFilesIn` hands it go into its evidence
 *   (OC-1, `recordTheirFiles`): each linked as `started`, by the kept files its own send's note
 *   names (SF24), and the earlier file `earlierFileOf` picked for it as `picked`.
 * - **`bring_file`**, into `/workspace/in` (`brought`); **`search_files`**, into the machine's cache
 *   (`searched`); **`hand_back_file`**, written into `in/` to compare an edited copy (`compared`).
 * - **A machine restored from a sealed copy** another job saved after it held a file (`restored`,
 *   in `projectForJob`): the copy holds the file, so the new job does.
 */
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import type { JobFileWay } from "@db/schema/compute-projects";
import { noteJobFiles } from "@db/services/compute-projects";
import { deleteMadeFileRows } from "@db/services/files";
import type { MadeFileRow } from "@db/services/files";
import { closeMadeFileLinks } from "@db/services/forgetting";
import { listOriginals } from "@agent/lib/media/originals";
import { logFailure } from "@agent/lib/messaging/trace";
import { dropPageCard } from "@agent/lib/pages/card";

type Store = Pick<BlobPort, "put" | "get" | "list" | "delete" | "deletePrefix">;

/** A job, by its own task and its root, as our code wrote them. */
interface RecordedJob {
  readonly taskId: string;
  readonly rootId: string;
}

/** A kept file, by the conversation it was kept under and its keyed folder. */
interface RecordedFile {
  readonly conversationId: string;
  readonly folder: string;
}

/**
 * That this job receives this kept file now. False when the row could not be written: the caller
 * then does not let the file in, since a forget finds a job only by its row.
 */
export async function noteFileInJob(
  job: RecordedJob,
  file: RecordedFile,
  way: Exclude<JobFileWay, "started" | "picked" | "restored">
): Promise<boolean> {
  try {
    await noteJobFiles(db, [
      {
        taskId: job.taskId,
        rootId: job.rootId,
        conversationId: file.conversationId,
        folder: file.folder,
        way,
        at: Date.now(),
      },
    ]);
    return true;
  } catch (cause) {
    logFailure("job file record", cause);
    return false;
  }
}

/**
 * That a new code job's evidence takes the words of these files of theirs at its start (OC-1), and
 * that it is handed this earlier file (SF1's pick), exactly as `theirFilesIn` and `earlierFileOf`
 * give them to it (SF24): each handed file by the kept files of its own send (`kept`, our names),
 * found among this chat's kept files. Only the files whose kept files were all found and linked come
 * back, and only those go in: one whose send kept nothing, or whose file is no longer kept, holds
 * nothing a forget could place, so its words stay out (fail closed). Undefined when the rows could
 * not be written or the files could not be read: the caller then puts no file's words in.
 */
export async function noteHandedFilesInJobs<
  TFile extends { readonly kept: readonly string[] },
>(input: {
  readonly jobs: readonly RecordedJob[];
  readonly conversationId: string;
  readonly files: readonly TFile[];
  /** The earlier file `earlierFileOf` picked for the job, by its kept folder (SF1, SF24). */
  readonly picked?: { readonly folder: string } | undefined;
  /** The turn's own stack and control, as `turnStack` gives them. */
  readonly reach: {
    readonly stack: { readonly blob: Store };
    readonly ctl: (signal?: AbortSignal) => Ctl;
  };
}): Promise<readonly TFile[] | undefined> {
  try {
    const wanted = new Set(input.files.flatMap((file) => file.kept));
    const kept =
      wanted.size === 0
        ? []
        : await listOriginals(
            input.conversationId,
            input.reach.stack.blob,
            input.reach.ctl(AbortSignal.timeout(10_000))
          );
    const folderOf = new Map(
      kept
        .filter((file) => wanted.has(file.name))
        .map((file) => [file.name, file.folder])
    );
    const handed = input.files.filter(
      (file) =>
        file.kept.length > 0 && file.kept.every((name) => folderOf.has(name))
    );
    const linked = new Map<string, JobFileWay>(
      handed.flatMap((file) =>
        file.kept.flatMap((name) => {
          const folder = folderOf.get(name);
          return folder === undefined ? [] : [[folder, "started"] as const];
        })
      )
    );
    if (input.picked !== undefined && !linked.has(input.picked.folder)) {
      linked.set(input.picked.folder, "picked");
    }
    const at = Date.now();
    await noteJobFiles(
      db,
      input.jobs.flatMap((job) =>
        [...linked].map(([folder, way]) => ({
          taskId: job.taskId,
          rootId: job.rootId,
          conversationId: input.conversationId,
          folder,
          way,
          at,
        }))
      )
    );
    return handed;
  } catch (cause) {
    logFailure("job file record", cause);
    return undefined;
  }
}

/**
 * What a job or a recipe run made after it held a file a forget took, ended (SF24): anything it made
 * may carry the file, as a byte-identical hand-back does. Outside a legal hold its bytes go from the
 * store (a page's kept card with them) and then its row; under a hold only its links stop, as any
 * made file's do. Says how many ended; one that could not be ended is counted apart.
 */
export async function endMadeFiles(input: {
  readonly rows: readonly Pick<MadeFileRow, "id" | "kind" | "blobKey">[];
  readonly stack: Parameters<typeof dropPageCard>[0]["stack"];
  readonly ctl: Ctl;
  readonly held: boolean;
}) {
  const now = new Date();
  let ended = 0;
  let failed = 0;
  const gone: string[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One file at a time, and a job makes few. */
  for (const row of input.rows) {
    try {
      if (input.held) {
        await closeMadeFileLinks(db, row.id, now);
        ended += 1;
        continue;
      }
      await input.stack.blob.delete(row.blobKey, input.ctl);
      if (
        row.kind === "page" &&
        !(await dropPageCard({
          stack: input.stack,
          ctl: input.ctl,
          blobKey: row.blobKey,
        }))
      ) {
        failed += 1;
        continue;
      }
      gone.push(row.id);
    } catch (cause) {
      logFailure("job made file forget", cause);
      failed += 1;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  ended += await deleteMadeFileRows(db, gone);
  return { ended, failed };
}
