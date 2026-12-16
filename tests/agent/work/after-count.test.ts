/**
 * QCN35: a job's worker answers from its count. On the live ask of 2026-12-03 the worker read on for
 * a minute after a count that handed it rows with subjects (three searches, two thread reads), and
 * its findings about three first-time senders replaced the answer; the role forbade it by words
 * alone. Now, once a count of a mailbox with rows is on the job, a fresh search of that mailbox is
 * not made, and a thread is read only where a listed row turns on it, a few a job, counted under the
 * job's lock. The gate the four mail tools ask; their own reads are never reached when it refuses.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { records as recordsCaps } from "@config/settings";
import { recordsEvidenceText, recordsSource } from "@core/records/evidence";
import type * as Tasks from "@db/services/tasks";

interface Kept {
  readonly id: string;
  readonly kind: string;
  readonly source: string;
  readonly text: string;
}

interface State {
  worker: boolean;
  kept: Kept[];
  taken: Set<string>;
}

const state = vi.hoisted((): State => ({
  worker: true,
  kept: [],
  taken: new Set(),
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () =>
    state.worker
      ? { taskId: "task-1", market: "au", kind: "connector", attempt: 1 }
      : undefined,
}));
vi.mock("@db/services/tasks", () => ({
  evidenceOfTask: () => Promise.resolve(state.kept),
  // The job's lock, as the real one keeps it: a thread read again is free, past `most` none.
  takeRowThreadRead: (
    ...[, , input]: Parameters<typeof Tasks.takeRowThreadRead>
  ) => {
    if (state.taken.has(input.thread)) return Promise.resolve(true);
    if (state.taken.size >= input.most) return Promise.resolve(false);
    state.taken.add(input.thread);
    return Promise.resolve(true);
  },
}));

const { heldAfterCount } = await import("@agent/lib/work/mailbox");

/** The session's auth, which the mocked identity reads nothing of. */
const auth: Parameters<typeof heldAfterCount>[0] = {
  current: null,
  initiator: null,
};

/** A count of their Gmail with rows, its first rows listed with the threads they turn on. */
function gmailCount(provider: "google" | "microsoft" = "google") {
  return {
    id: "rec-1",
    kind: "connector",
    source: recordsSource,
    text: recordsEvidenceText(
      { source: "mail", provider, listed: ["m1.1", "m1.2", "m1.3", "m1.4"] },
      [
        { row: "m1.1", line: "Ravi Menon: no answer.", thread: "t-ravi" },
        { row: "m1.2", line: "Asha Rao: no answer.", thread: "t-asha" },
        { row: "m1.3", line: "Noor Aziz: no answer.", thread: "t-noor" },
        { row: "m1.4", line: "Kiran Das: no answer.", thread: "t-kiran" },
        { row: "m1.5", line: "Lea Wong: in touch." },
      ]
    ).text,
  };
}

describe("a worker reads its mailbox after a count only for a listed row's reason (QCN35)", () => {
  beforeEach(() => {
    state.worker = true;
    state.kept = [];
    state.taken = new Set();
  });

  it("refuses a fresh search of the mailbox a count answered, with what to do instead", async () => {
    state.kept = [gmailCount()];
    const note = await heldAfterCount(auth, "google", {});
    expect(note).toContain("Answer from its rows");
    expect(note).toContain("gmail-read-thread");
    // Outlook is another mailbox: its search still runs.
    expect(await heldAfterCount(auth, "microsoft", {})).toBeUndefined();
  });

  it(`reads a listed row's own thread, at most ${String(recordsCaps.threadReads)} a job, and the same one again freely`, async () => {
    state.kept = [gmailCount()];
    expect(
      await heldAfterCount(auth, "google", { thread: "t-ravi" })
    ).toBeUndefined();
    expect(
      await heldAfterCount(auth, "google", { thread: "t-asha" })
    ).toBeUndefined();
    expect(
      await heldAfterCount(auth, "google", { thread: "t-noor" })
    ).toBeUndefined();
    expect(
      await heldAfterCount(auth, "google", { thread: "t-ravi" })
    ).toBeUndefined();
    expect(
      await heldAfterCount(auth, "google", { thread: "t-kiran" })
    ).toContain("Answer from the rows");
  });

  it("reads no thread a listed row does not turn on", async () => {
    state.kept = [gmailCount()];
    expect(
      await heldAfterCount(auth, "google", { thread: "t-elsewhere" })
    ).toContain("only a listed row's own thread");
  });

  it("holds nothing before a count, outside a job, or after a count that found no rows", async () => {
    expect(await heldAfterCount(auth, "google", {})).toBeUndefined();
    state.kept = [
      {
        ...gmailCount(),
        text: recordsEvidenceText({ source: "mail", provider: "google" }, [])
          .text,
      },
    ];
    expect(await heldAfterCount(auth, "google", {})).toBeUndefined();
    state.kept = [gmailCount()];
    state.worker = false;
    expect(await heldAfterCount(auth, "google", {})).toBeUndefined();
  });
});
