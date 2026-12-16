import { z } from "zod";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { db } from "@db";
import { openJobSecret, sealedHandlePattern } from "@db/services/code-jobs";
import { readTask } from "@db/services/tasks";
import { registeredTool } from "@agent/lib/registry/define";

/** A path as one shell word, whatever it holds. */
function shellWord(path: string) {
  return `'${path.replaceAll("'", `'\\''`)}'`;
}

/** Read a stream to its end and drop what it said: qpdf's words can name their file. */
async function drain(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  /* oxlint-disable eslint/no-await-in-loop -- A stream is read in order, to its end. */
  for (;;) {
    const { done } = await reader.read();
    if (done) return;
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** Said to the model when it does not open, in our words: never anything the file or qpdf said. */
const notOpened = {
  handle:
    "That sealed password does not open here: ask in could_not_check for the file's password again.",
  path: "Give a PDF under /workspace/in, as bring_file put it there.",
  password:
    "The password they gave did not open this PDF. Say so in could_not_check; never guess one.",
  failed:
    "The PDF could not be opened on this machine. Say so in could_not_check.",
} as const;

/**
 * A locked PDF opened with the password they gave (WS-02, decision HX45), which no model ever
 * sees: start_task sealed it the moment it arrived, and the job's assignment carries only the
 * sealed handle. Our code opens the handle for this job's own conversation and before its
 * deadline, and hands the password to `qpdf` on its standard input, so it is in no command line,
 * environment, file, tool result, record or model call. The unlocked copy is written beside the
 * original; the original stays as it came.
 */
export default registeredTool("tool/unlock-file", {
  inputSchema: z.object({
    file: z.string().trim().min(1).max(300),
    sealed_password: z.string().trim().regex(sealedHandlePattern).max(4000),
  }),
  async execute({ file, sealed_password: handle }, context) {
    const worker = taskWorkerIdentity(context.session.auth);
    const task = worker ? await readTask(db, worker.taskId) : undefined;
    if (!task) return { unlocked: false, say: notOpened.handle };
    const password = await openJobSecret({
      conversationId: task.conversationId,
      handle,
      now: Date.now(),
    });
    if (password === undefined)
      return { unlocked: false, say: notOpened.handle };
    const sandbox = await context.getSandbox();
    const source = sandbox.resolvePath(file);
    if (
      !source.startsWith("/workspace/in/") ||
      !source.toLowerCase().endsWith(".pdf")
    ) {
      return { unlocked: false, say: notOpened.path };
    }
    const target = source.replace(/\.pdf$/iu, ".unlocked.pdf");
    const started = Date.now();
    const run = await sandbox.spawn({
      command: `qpdf --password-file=- --decrypt -- ${shellWord(source)} ${shellWord(target)}`,
      stdin: true,
      signal: context.abortSignal,
    });
    const writer = run.stdin?.getWriter();
    if (!writer) {
      await run.kill();
      return { unlocked: false, say: notOpened.failed };
    }
    await writer.write(new TextEncoder().encode(`${password}\n`));
    await writer.close();
    // What qpdf prints is read to its end and never shown: it can name the file.
    await Promise.all([drain(run.stdout), drain(run.stderr)]);
    const { exitCode } = await run.wait();
    // qpdf's own codes: 0 done, 3 done with warnings, 2 an error, the wrong password among them.
    const opened = exitCode === 0 || exitCode === 3;
    const evidenceId = await recordEvidence(context, {
      kind: "execution",
      source: "unlock_file",
      text: opened
        ? `Opened ${target.split("/").at(-1) ?? "the PDF"} with the password they gave, which was never shown (exit code ${String(exitCode)} after ${((Date.now() - started) / 1000).toFixed(1)} s).`
        : `The password they gave did not open ${source.split("/").at(-1) ?? "the PDF"} (exit code ${String(exitCode)}).`,
    });
    return opened
      ? { unlocked: true, path: target, evidence_id: evidenceId }
      : {
          unlocked: false,
          say: exitCode === 2 ? notOpened.password : notOpened.failed,
          evidence_id: evidenceId,
        };
  },
});
