/**
 * The shape of the memory kill of 2026-12-04, made up: a Graph listing of message headers as a
 * records read asks for them (who and when, no words, OWN60), about 0.7 MB on the wire for 1,000,
 * as the reader measured. No person's data. And what the heap gave out across a call, so a walk or
 * a read that copies every level again shows as a number a test holds under a stated cap.
 */
import { getHeapStatistics } from "node:v8";
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";

/** A Graph listing of `count` message headers, as a records read asks for (OWN60). */
export function headersListing(count: number, from = "inbox"): JsonValue {
  return {
    "@odata.context": "https://graph.microsoft.com/v1.0/$metadata#messages",
    value: Array.from({ length: count }, (_, at) => ({
      "@odata.etag": `W/"CQAAABYAAAD${String(at).padStart(6, "0")}"`,
      id: `AAMkAG${from}${String(at).padStart(8, "0")}${"Q".repeat(120)}`,
      conversationId: `AAQkAG${String(at % 300).padStart(8, "0")}${"R".repeat(60)}`,
      receivedDateTime: "2026-11-30T09:15:00Z",
      sentDateTime: "2026-11-30T09:14:58Z",
      from: {
        emailAddress: {
          name: `Person ${String(at)}`,
          address: `person${String(at)}@example.com`,
        },
      },
      toRecipients: [
        { emailAddress: { name: "Me", address: "me@example.com" } },
      ],
      ccRecipients: [
        {
          emailAddress: {
            name: `Copy ${String(at)}`,
            address: `copy${String(at)}@example.org`,
          },
        },
      ],
    })),
    "@odata.nextLink":
      "https://graph.microsoft.com/v1.0/me/messages?$skip=1000",
  };
}

/** Node's count of every byte its heap has given out, where this Node keeps one. */
const heapCountSchema = z.looseObject({
  total_allocated_bytes: z.number().optional(),
});

function allocatedSoFar() {
  return heapCountSchema.parse(getHeapStatistics()).total_allocated_bytes;
}

/**
 * Bytes the heap gave out across a call, garbage included (Node's `total_allocated_bytes`), or the
 * heap's growth on a Node that does not count it.
 */
export async function allocatedAcross(run: () => Promise<void> | void) {
  const before = allocatedSoFar();
  const heapBefore = process.memoryUsage().heapUsed;
  await run();
  const after = allocatedSoFar();
  return before !== undefined && after !== undefined
    ? after - before
    : process.memoryUsage().heapUsed - heapBefore;
}
