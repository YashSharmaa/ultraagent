import { defineHook } from "eve/hooks";
import { logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { placeJobStep } from "@agent/lib/orchestration/status";

/**
 * What the code is doing, in our own fixed words, from which tool it asked for and nothing else:
 * never a command, a path, a file's name or what it printed. Shown on the job's card where the
 * card changes in place (LM5); where it does not, the job's silence line covers a quiet stretch
 * (`status.ts`), so no extra bubble goes from here.
 */
const lines = new Map([
  ["bring_file", "Bringing your file onto the machine."],
  ["bring_page_file", "Bringing in the file from the page."],
  ["bring_connector_data", "Bringing in what it needs from your account."],
  ["unlock_file", "Opening your locked file."],
  ["bash", "Running the code."],
  ["run_job", "Running the longer part of it."],
  ["fan_out", "Reading each item on its own."],
  ["python_session", "Working it out in Python."],
  ["search_files", "Looking through your files."],
  ["check_results", "Checking the figures a second way."],
  ["hand_back_file", "Getting your file ready."],
]);

/** The last line each run placed, so twenty commands in a row change the card once. */
const placed = new Map<string, string>();
const mostRemembered = 500;

function isNew(sessionId: string, line: string) {
  if (placed.get(sessionId) === line) return false;
  placed.delete(sessionId);
  placed.set(sessionId, line);
  if (placed.size > mostRemembered) {
    const [oldest] = placed.keys();
    if (oldest !== undefined) placed.delete(oldest);
  }
  return true;
}

export default defineHook({
  events: {
    "call.requested"(event, ctx) {
      const line = lines.get(event.data.capability.name);
      const taskId = taskWorkerIdentity(ctx.session.auth)?.taskId;
      if (line === undefined || taskId === undefined) return;
      if (!isNew(ctx.session.id, line)) return;
      void placeJobStep(taskId, line).catch((cause: unknown) => {
        logFailure("code status", cause);
      });
    },
  },
});
