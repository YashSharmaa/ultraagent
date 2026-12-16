/**
 * eve's `read_file`, on this job's own machine, as HX-E's read-back sizing wraps it: every card
 * number taken out of text (S-INJ-2), and every picture sized before the model sees it, decoded in
 * the machine rather than in our process (S-LEAK-6).
 *
 * A text file reads where it sits first (CH-VERDICT-FIRST, decision CJ3): its lines, how many the
 * file has and the offset to read on from, then the lines, held to 31,000 characters by keeping
 * whole lines from the start and the end and naming the lines left out with the offset and limit
 * that read them. eve's own result put those paging fields after the lines, as JSON, and the shared
 * bound cut them off any default read past about 31,000 characters. A picture or a PDF goes to the
 * model as eve shows it. Each text read counts its length against the cut (`tool.output`).
 *
 * The code agent's `read_file` and its fan-out children's are this one tool, since a child opens a
 * long item itself and its model reads through the same bound.
 */
import { defineTool } from "eve/tools";
import { readFile } from "eve/tools/read_file";
import type {
  ReadFileToolInput,
  ReadFileToolOutput,
} from "eve/tools/read_file";
import { fileView } from "@core/compute/result-view";
import { toolOutputBucketOf } from "@core/telemetry/counters";
import { sizedReadFile } from "@agent/lib/compute/readback";
import { traceMetric } from "@agent/lib/messaging/trace";
import { inCallTrace } from "@agent/lib/messaging/trace-scope";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { oneResult } from "./final";

// eve's own definition's fields, as the sized read takes them, with this tool's own calls: a defined
// tool is spread by no file (its definer's brand, PRG285), and the sized read adds only `execute`.
export const pagedReadFile = defineTool<ReadFileToolInput, ReadFileToolOutput>({
  ...readFile,
  // In its call's trace, as every tool defined through the registry is (BW21).
  execute: (input, context) =>
    inCallTrace(context, async () => {
      const read = await oneResult(sizedReadFile.execute(input, context));
      if (read.file === undefined) {
        traceMetric("tool.output", 1, {
          market: taskWorkerIdentity(context.session.auth)?.market,
          kind: "read_file",
          class: toolOutputBucketOf(read.content.length),
        });
      }
      return read;
    }),
  async toModelOutput(output) {
    if (output.file !== undefined && sizedReadFile.toModelOutput) {
      return await sizedReadFile.toModelOutput(output);
    }
    return {
      type: "text",
      value: fileView({
        path: output.path,
        content: output.content,
        totalLines: output.totalLines,
        nextOffset: output.nextOffset,
        truncated: output.truncated,
      }),
    };
  },
});
