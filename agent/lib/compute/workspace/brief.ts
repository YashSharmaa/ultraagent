/**
 * What `run_code` adds to a code job's message about the person's workspace (decisions HX160 and
 * HX164): the files the job names by reference, each looked up by our code in the workspace of the
 * person its own row is for, with its name, kind, size and day (never a word from inside it), and
 * the job's own working folder under `projects/`. A ref of anyone else's, or one no longer kept,
 * reads as not found. Steps, because they read the job's record and the bucket: nothing but steps
 * lives here, so the workflow's bundle leaves the rest behind.
 */
import { productionComposition } from "@compose/production";
import { projectFolderName } from "@core/compute/workspace";
import { db } from "@db";
import { readTask } from "@db/services/tasks";
import { logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { ownerOf, readWorkspace } from "./places";
import { entryView } from "./view";

const refsIn = /\bws_[0-9a-f]{32}\b/gu;
const mostRefs = 20;

/**
 * The lines a job's message gets: its working folder, and each named file of theirs. Empty when
 * the job cannot be read; the job then runs as it would have, bringing files in by name.
 */
export async function workspaceBriefOf(
  auth: Parameters<typeof taskWorkerIdentity>[0],
  message: string,
  refs: readonly string[]
): Promise<string> {
  "use step";
  try {
    const worker = taskWorkerIdentity(auth);
    if (!worker) return "";
    const task = await readTask(db, worker.taskId);
    if (!task || task.market !== worker.market) return "";
    const folder = projectFolderName(task.label, task.id);
    const lines = [
      `Your working folder for this job is /workspace/projects/${folder}/: keep its scripts and working files there, where they stay with their workspace for 7 days after its last use. Their files come in under /workspace/in, and files for them go to /workspace/out.`,
    ];
    // The job's own record names its file too (SF1): a ref our code put after the assignment
    // reaches the code agent whether or not the relay copied it into its message.
    const named = [
      ...refs,
      ...(message.toLowerCase().match(refsIn) ?? []),
      ...(task.assignment.toLowerCase().match(refsIn) ?? []),
    ].map((ref) => ref.trim().toLowerCase());
    // The messages it answers and what it was told before them, by its record (SXS2-P1-11).
    const own = new Set([...task.ownMessageIds, ...task.contextMessageIds]);
    if (named.length === 0 && own.size === 0) return lines.join("\n");
    const owner = await ownerOf(task);
    // As the person whose job it is, as every other read of a worker's (`turnStack`): the gate
    // opens a market's store at `internal` or `beta` only to a subject it lists, so a read with no
    // subject found none of their files ("workspace read failed: chain.empty" on every replay
    // since at least 3 December), and the code agent was told of no file and answered "The CSV
    // wasn't attached" or "No lease PDF was attached" with the file there (RPL34).
    const { entries } = await readWorkspace({
      owner,
      store: productionComposition.stackFor(task.market).blob,
      ctl: {
        market: task.market,
        signal: AbortSignal.timeout(20_000),
        correlationHash: task.subjectHash,
      },
    });
    // Every file that came in the messages the job answers or was told, by its record, whoever named
    // it or not (SXS2-P1-9, SXS2-P1-12): on the acceptance run (39) the agreement came on its own and
    // was answered, then the PO and the question, and the code job brought none of the files in.
    const ownFiles = entries.flatMap((entry) =>
      entry.place === "in" &&
      (entry.original.messageIds ?? []).some((id) => own.has(id))
        ? [entry.ref]
        : []
    );
    const wanted = [...new Set([...ownFiles, ...named])].slice(0, mostRefs);
    if (wanted.length === 0) return lines.join("\n");
    lines.push(
      "Their files for this job, by ref (bring each in with bring_file and its ref):"
    );
    for (const ref of wanted) {
      const entry = entries.find((candidate) => candidate.ref === ref);
      if (!entry) {
        lines.push(`- ${ref}: not a file of theirs that is kept now.`);
        continue;
      }
      const view = entryView(entry, undefined);
      const size = "size" in view ? `, ${view.size}` : "";
      lines.push(
        `- ${ref}: ${view.place}${entry.place === "projects" ? "" : entry.name}, ${view.what}${size}, came ${view.came}${view.via === undefined ? "" : ` via ${view.via}`}.`
      );
    }
    return lines.join("\n");
  } catch (cause) {
    logFailure("workspace brief", cause);
    return "";
  }
}
