/**
 * eve-integration F2: a browser job under a background worker has the worker's own session as its
 * root, which holds nothing of theirs, so "upload my CV to this form" answered "gone". The same
 * file is now found among their conversation's kept files, through the job's own row (HX14), and
 * only when its bytes hash to the folder in the path the assignment gave. Another conversation's
 * file is never found that way.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localFsDefinition } from "@adapters/blob/local-fs/definition";
import { originalFormatOf } from "@core/media/originals";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { keepTheirOriginals } from "@agent/lib/media/originals";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import { simplePdf } from "@tests/helpers/simple-pdf";

const task = {
  id: "7d6f0e0e-1c8b-4a51-9a9c-0d5c6f2e9b10",
  rootId: "7d6f0e0e-1c8b-4a51-9a9c-0d5c6f2e9b10",
  conversationId: "0b0e1f6e-3c3a-4f6f-8c2e-9a1d2b3c4d5e",
  userId: "user-1",
  market: "in",
  channel: "telegram",
  subjectHash: "s",
  traceId: "t",
  attempts: 1,
  grantedTools: ["run_browser"],
  kind: "browser",
};

vi.mock("@db", () => ({ db: {} }));
// What they chose to keep is the rights layer's (RR13, RR14), read from the database; these keep
// files for someone who chose nothing and is not in incognito.
vi.mock("@agent/lib/rights/keeping", () => ({
  whatTheyKeep: () => Promise.resolve({ anything: true, recordings: true }),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: () => Promise.resolve(task),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));
vi.mock("@compose/production", () => ({ productionComposition: {} }));

const { readTheirFile } =
  await import("@agent/subagents/browser-agent/lib/their-files");

const ctl: Ctl = { market: "in", signal: new AbortController().signal };
let root: string;
let store: BlobPort;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "their-file-"));
  store = localFsDefinition.create({
    env: { BLOB_LOCAL_DIR: root },
    fetch: () => Promise.reject(new Error("no network")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A browser agent's session under a worker: its root is the worker's session, not theirs. */
// SAFETY: A session context with the fields this reads.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A session context with the fields this reads.
const underWorker = {
  session: {
    // SAFETY: A task row with the fields a worker's identity is made from.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A task row with the fields a worker's identity is made from.
    auth: { current: taskWorkerAuth(task as never), initiator: null },
    parent: {
      rootSessionId: "the-worker-session",
      sessionId: "the-worker-session",
      callId: "c",
      turn: { id: "t", sequence: 0 },
    },
  },
} as never;

describe("their file, for a browser job under a worker", () => {
  it("is found among their kept files, byte for byte, by the hash in its path", async () => {
    const cv = simplePdf({ pages: [["Curriculum vitae"]] });
    await keepTheirOriginals(
      [{ index: 0, bytes: cv, format: originalFormatOf(cv) }],
      { conversationId: task.conversationId },
      store,
      ctl
    );
    const hash = createHash("sha256").update(cv).digest("hex").slice(0, 16);
    const file = await readTheirFile(
      underWorker,
      { blob: store },
      ctl,
      `/workspace/.eve/attachments/${hash}/cv.pdf`
    );
    expect(file).toMatchObject({
      name: "cv.pdf",
      mediaType: "application/pdf",
    });
    expect("bytes" in file && Buffer.from(file.bytes)).toEqual(Buffer.from(cv));
  });

  it("is never another conversation's, whatever path it is given", async () => {
    const other = simplePdf({ pages: [["Someone else"]] });
    await keepTheirOriginals(
      [{ index: 0, bytes: other, format: originalFormatOf(other) }],
      { conversationId: "9f9f9f9f-0000-4000-8000-000000000000" },
      store,
      ctl
    );
    const hash = createHash("sha256").update(other).digest("hex").slice(0, 16);
    expect(
      await readTheirFile(
        underWorker,
        { blob: store },
        ctl,
        `/workspace/.eve/attachments/${hash}/x.pdf`
      )
    ).toEqual({ refused: "gone" });
  });
});
