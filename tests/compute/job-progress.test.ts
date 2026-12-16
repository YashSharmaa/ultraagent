/**
 * How far a stopped job's long job had got (decision XH9): read from the records the watch keeps,
 * by the job's own id or its root's, as numbers only, so "cancel" can say it.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { BlobEntry } from "@core/ports/blob";

vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: { metric: () => undefined, span: () => undefined },
  },
}));

const { jobRecordKey, progressOfJobs, writeJobRecord } =
  await import("@agent/lib/compute/workspace/records");

function memoryStore() {
  const objects = new Map<string, { bytes: Uint8Array; modifiedAt: number }>();
  return {
    put(key: string, bytes: Uint8Array) {
      objects.set(key, { bytes, modifiedAt: Date.now() });
      return Promise.resolve();
    },
    get: (key: string) => Promise.resolve(objects.get(key)?.bytes),
    list: (prefix: string) =>
      Promise.resolve(
        [...objects]
          .filter(([key]) => key.startsWith(`${prefix}/`))
          .map(([key, value]): BlobEntry => ({
            key,
            bytes: value.bytes.length,
            modifiedAt: value.modifiedAt,
          }))
      ),
  };
}

const ctl = { market: "in", signal: AbortSignal.timeout(10_000) };

type Progress = Parameters<typeof writeJobRecord>[2]["progress"];

/** A running long job's record, with its progress where it wrote any. */
function record(ids: { taskId: string; rootId: string }, progress: Progress) {
  return {
    v: 1 as const,
    ...ids,
    folder: ".jobs/run-abc123",
    state: "running" as const,
    startedAt: 1,
    updatedAt: 2,
    changesSeen: 0,
    resumes: 0,
    progress,
  };
}

describe("how far a stopped job had got", () => {
  it("says a long job's progress by its task or its root, and nothing for a job with no numbers", async () => {
    const store = memoryStore();
    const conversationId = randomUUID();
    const counted = { taskId: randomUUID(), rootId: randomUUID() };
    const percent = { taskId: randomUUID(), rootId: randomUUID() };
    const silent = { taskId: randomUUID(), rootId: randomUUID() };
    for (const [ids, progress] of [
      [counted, { done: 340, total: 1000 }],
      [percent, { percent: 42 }],
      [silent, undefined],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Three records, one after another.
      await writeJobRecord(
        store,
        jobRecordKey({
          conversationId,
          taskId: ids.taskId,
          folder: ".jobs/run-abc123",
        }),
        record(ids, progress),
        ctl
      );
    }
    const got = await progressOfJobs(
      store,
      conversationId,
      [counted.rootId, percent.taskId, silent.rootId],
      ctl
    );
    expect(Object.fromEntries(got)).toEqual({
      [counted.rootId]: "340 of 1000",
      [percent.taskId]: "42%",
    });
  });
});
