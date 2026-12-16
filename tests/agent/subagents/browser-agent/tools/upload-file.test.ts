/**
 * upload_file asks by the file's name and the site's. A file field inside a frame belongs to the
 * frame's site, whatever page holds the frame: a job board's page with an applicant system's form
 * in it names both, so their yes is to the site that gets the file (cold audit 241).
 */
import { describe, expect, it, vi } from "vitest";
import type { ElementTarget } from "@core/ports/browser";
import type * as EveContext from "eve/context";
import { toolContextFor } from "@tests/helpers/tool-context";

// The run's state in memory, as a worker's session keeps it: where the browser stands is read off
// it before the field is (BW40).
vi.mock("eve/context", async (original) => ({
  ...(await original<typeof EveContext>()),
  defineState: <T>(_name: string, initial: () => T) => {
    let value = initial();
    return {
      get: () => value,
      update: (change: (current: T) => T) => {
        value = change(value);
      },
    };
  },
}));

const field: ElementTarget = {
  role: "textbox",
  name: "Upload your CV",
  origin: "https://ats.example",
  topOrigin: "https://jobs.example",
  enabled: true,
  pageText: "Apply",
};

vi.mock("@agent/subagents/browser-agent/lib/session", async (original) => ({
  ...(await original<object>()),
  ownedBrowser: () =>
    Promise.resolve({
      port: {
        target: () => Promise.resolve(field),
        // Where the browser stands, read at the start (BW40): the job's own page.
        observe: () => Promise.resolve({ url: "https://jobs.example/apply" }),
      },
      ctl: { market: "us", signal: new AbortController().signal },
      stack: {},
    }),
}));
vi.mock("@agent/subagents/browser-agent/lib/their-files", () => ({
  readTheirFile: () => Promise.resolve({ name: "cv.pdf" }),
  theirFileWords: () => "",
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve(undefined),
}));

const { default: uploadFile } =
  await import("@agent/subagents/browser-agent/tools/upload_file");

describe("an upload into a frame", () => {
  it("names the page's site and the frame's that gets the file", async () => {
    const approval = uploadFile.approval;
    if (!approval || !("request" in approval)) throw new Error("no gate");
    const verdict = await approval.request({
      ...toolContextFor(),
      abortSignal: new AbortController().signal,
      toolName: "upload_file",
      toolInput: { session_id: "b1", ref: "e1", file_path: "cv.pdf" },
    });
    expect(JSON.stringify(verdict)).toContain(
      "jobs.example (through ats.example)"
    );
  });
});
