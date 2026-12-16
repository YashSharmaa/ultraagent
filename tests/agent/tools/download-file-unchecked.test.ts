/**
 * A file a site offered, downloaded in a job (`download_file`): the words the screen could not read,
 * or that no screen read here, reach the job's record, which the judge reads, said to be unchecked,
 * as the worker is told them (SBD4; the outside review of 2026-12-08, part B finding 3). The worker
 * was told; the record kept the words bare, so the judge read them as checked. A fake screen at its
 * edge (clean, held, late, off); a made-up site and file.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ScreenModule from "@agent/lib/messaging/screen";
import type {
  EvidenceInput,
  recordEvidence,
} from "@agent/lib/orchestration/worker";
import { toolContextFor } from "@tests/helpers/tool-context";

interface State {
  screen: "clean" | "held" | "late" | "off";
  evidence: EvidenceInput[];
}
const state = vi.hoisted((): State => ({ screen: "clean", evidence: [] }));

const lateNote = "This text could not be checked just now.";
const offNote = "No screen read this.";
const words = "Invoice 2231: 3 boxes of paper, $41, due 12 December.";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({
      conversationId: "c1",
      userId: "u1",
      market: "dev",
    }),
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({ taskId: "t1", rootId: "r1", market: "dev" }),
}));
vi.mock("@agent/lib/documents/files", () => ({
  keepMadeFile: () => Promise.resolve({ id: "f1" }),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (...[, item]: Parameters<typeof recordEvidence>) => {
    state.evidence.push(item);
    return Promise.resolve("e1");
  },
}));
vi.mock("@agent/subagents/browser-agent/lib/standing", () => ({
  standingBrowser: () =>
    Promise.resolve({
      port: {
        download: () =>
          Promise.resolve({
            name: "invoice.txt",
            mediaType: "text/plain",
            bytes: new TextEncoder().encode(words),
          }),
      },
      ctl: { market: "dev", signal: new AbortController().signal },
      stack: {},
      page: { url: "https://supplies.example/account" },
    }),
}));
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<typeof ScreenModule>()),
  screenedRead: (...[, text]: Parameters<typeof ScreenModule.screenedRead>) =>
    Promise.resolve(
      state.screen === "held"
        ? { text: "[held]", status: "injected", note: "Held back." }
        : state.screen === "late"
          ? { text, status: "unscreened", note: lateNote }
          : state.screen === "off"
            ? { text, status: undefined, note: offNote }
            : { text, status: "clean", note: undefined }
    ),
}));

const { default: downloadFile } =
  await import("@agent/subagents/browser-agent/tools/download_file");

async function downloaded() {
  const result = await downloadFile.execute(
    { session_id: "s1", ref: "e12" },
    toolContextFor()
  );
  return { result, kept: state.evidence[0]?.text ?? "" };
}

beforeEach(() => {
  state.screen = "clean";
  state.evidence.length = 0;
});

describe("a downloaded file's words reach the judge as the screen read them (SBD4)", () => {
  it("unread by the screen: the record says so before the words (was bare)", async () => {
    state.screen = "late";
    const { result, kept } = await downloaded();
    expect(result).toMatchObject({ downloaded: true, screen: lateNote });
    expect(kept).toContain(`${lateNote}\n${words}`);
  });

  it("read by no screen here: the record says so before the words", async () => {
    state.screen = "off";
    const { kept } = await downloaded();
    expect(kept).toContain(`${offNote}\n${words}`);
  });

  it("read clean: the record holds the words alone, as before", async () => {
    const { kept } = await downloaded();
    expect(kept).toContain(words);
    expect(kept).not.toContain(lateNote);
  });

  it("held: the record holds the screen's notice, not the words", async () => {
    state.screen = "held";
    const { kept } = await downloaded();
    expect(kept).not.toContain(words);
    expect(kept).toContain("[held]");
  });
});
