/**
 * "Tabulate every invoice in my mail this year" (decision AD9; plan 8, test 11): our code pages
 * through their connected mail a month at a time, through the account's own door, and writes what
 * it found into the job's machine for code to loop over, with the PDFs attached. It only reads; a
 * program attached to a mail never comes in; and it says when there may be more than it brought.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { withConnectedAccount } from "@agent/lib/google-workspace/client";
import type {
  EvidenceInput,
  recordEvidence,
} from "@agent/lib/orchestration/worker";
import { oneResult } from "@agent/subagents/code-agent/lib/final";
import { codeJob, jobContext } from "@tests/helpers/code-job";
import { fakeMachine, onMachine, textOn } from "@tests/helpers/fake-machine";
import { toolContextFor } from "@tests/helpers/tool-context";

interface State {
  searches: string[];
  evidence: EvidenceInput[];
  reads: number;
  full: boolean;
  /** The accounts whose data each bring marked in their project (HX167). */
  marked: string[];
}

const state = vi.hoisted((): State => ({
  searches: [],
  evidence: [],
  reads: 0,
  full: false,
  marked: [],
}));

const task = codeJob();

const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0]);

const stack = {
  mail: {
    search: ({ text, maxResults }: { text: string; maxResults: number }) => {
      state.searches.push(text);
      const month = /after:(\d{4}\/\d{2})/u.exec(text)?.[1] ?? "none";
      const count = state.full ? maxResults : 1;
      return Promise.resolve(
        Array.from({ length: count }, (_unused, index) => ({
          id: `${month}-${String(index)}`,
          threadId: `t-${month}-${String(index)}`,
          from: "billing@vendor.example",
          to: "me@example.com",
          subject: "Invoice",
          date: `${month}/05`,
          messageId: undefined,
          snippet: "Your invoice for card 4242 4242 4242 4242 is attached",
          labels: ["INBOX"],
        }))
      );
    },
    readThread: ({ threadId }: { threadId: string }) =>
      Promise.resolve({
        id: threadId,
        messages: [
          {
            id: threadId.slice(2),
            threadId,
            from: undefined,
            to: undefined,
            subject: undefined,
            date: undefined,
            messageId: undefined,
            snippet: "",
            labels: [],
            body: "",
            attachments: [
              {
                attachmentId: "a1",
                filename: "invoice.pdf",
                size: pdf.byteLength,
              },
              {
                attachmentId: "a2",
                filename: "invoice.pdf.exe",
                size: exe.byteLength,
              },
              {
                attachmentId: "a3",
                filename: "renamed.pdf",
                size: exe.byteLength,
              },
            ],
          },
        ],
      }),
    readAttachment: ({ attachmentId }: { attachmentId: string }) =>
      Promise.resolve(attachmentId === "a1" ? pdf : exe),
  },
  calendar: {
    listEvents: ({ timeMin }: { timeMin: string }) =>
      Promise.resolve([
        {
          id: `e-${timeMin}`,
          summary: "Board meeting",
          start: timeMin,
          end: timeMin,
          location: undefined,
          description: undefined,
          attendees: ["a@example.com"],
          organizer: undefined,
          status: "confirmed",
        },
      ]),
  },
};

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () => Promise.resolve(task),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (...[, item]: Parameters<typeof recordEvidence>) => {
    state.evidence.push(item);
    return Promise.resolve("e1");
  },
  noteWorkerRead: () => {
    state.reads += 1;
    return Promise.resolve(true);
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: { blob: {} },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/compute/snapshot", () => ({
  noteAccountDataInProject: (mark: {
    conversationId: string;
    account: string;
  }) => {
    state.marked.push(`${mark.conversationId}:${mark.account}`);
    return Promise.resolve(true);
  },
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  withConnectedAccount: (
    ...[, , , ability, execute]: Parameters<typeof withConnectedAccount>
  ) => {
    // Only reads are ever asked for.
    if (!ability.endsWith(".read")) throw new Error(`asked for ${ability}`);
    return execute(
      // SAFETY: the account's ports as these tools call them: mail, calendar and contacts.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A fake of the three ports read here.
      stack as never,
      { accessToken: "never-seen" },
      { market: "in", signal: new AbortController().signal }
    );
  },
}));

const { default: bringConnectorData, monthWindows } =
  await import("@agent/subagents/code-agent/tools/bring_connector_data");

let box: ReturnType<typeof fakeMachine>;

type BringInput = Parameters<typeof bringConnectorData.execute>[0];

/** An input with the defaults the tool's schema fills in. */
function input(
  given: Partial<BringInput> & Pick<BringInput, "source">
): BringInput {
  return { account: "google", attachments: false, ...given };
}

function run(given: Partial<BringInput> & Pick<BringInput, "source">) {
  return oneResult(
    bringConnectorData.execute(input(given), onMachine(jobContext(task), box))
  );
}

/** One line of what it wrote: a message's facts, with the attachments it brought. */
const lineSchema = z.looseObject({
  attachments: z
    .array(z.object({ name: z.string(), path: z.string() }))
    .optional(),
});

beforeEach(() => {
  state.searches = [];
  state.evidence = [];
  state.reads = 0;
  state.full = false;
  state.marked = [];
  box = fakeMachine();
});

describe("months between two dates", () => {
  it("are whole months, the last cut at the end date", () => {
    expect(monthWindows("2026-01-15", "2026-03-10")).toEqual([
      { from: "2026-01-15", to: "2026-02-01" },
      { from: "2026-02-01", to: "2026-03-01" },
      { from: "2026-03-01", to: "2026-03-10" },
    ]);
  });
});

describe("bring_connector_data", () => {
  it("pages through a year of their mail a month at a time, and brings the PDFs attached", async () => {
    const brought = await run({
      source: "mail",
      query: "invoice",
      since: "2026-01-01",
      until: "2027-01-01",
      attachments: true,
    });
    expect(state.searches).toHaveLength(12);
    expect(state.searches[0]).toBe(
      "invoice after:2026/01/01 before:2026/02/01"
    );
    expect(brought).toMatchObject({
      brought: true,
      rows: 12,
      attachments: 12,
      may_have_more: false,
    });
    if (!("path" in brought)) throw new Error("nothing brought");
    const lines = (textOn(box, brought.path ?? "") ?? "")
      .trim()
      .split("\n")
      .map((line) => lineSchema.parse(JSON.parse(line)));
    expect(lines).toHaveLength(12);
    // A card number in what other people wrote never reaches the machine in full.
    expect(JSON.stringify(lines)).not.toContain("4242 4242 4242 4242");
    const [attached] = lines[0]?.attachments ?? [];
    expect(attached?.name).toBe("invoice.pdf");
    expect(attached?.path).toMatch(
      /^\/workspace\/in\/mail-[0-9a-f]{10}\/[0-9a-f]{10}\.pdf$/u
    );
    // A program attached to a mail, whatever it is called, never comes in.
    expect([...box.files.values()].some((content) => content[0] === 0x4d)).toBe(
      false
    );
    expect(state.reads).toBe(1);
    expect(state.evidence[0]?.source).toBe("bring_connector_data");
    // Their project now holds the account's data, so disconnecting it ends the project (HX167).
    expect(state.marked).toEqual([`${task.conversationId}:google`]);
  });

  it("says there may be more when a month came back full", async () => {
    state.full = true;
    const brought = await run({
      source: "mail",
      query: "invoice",
      since: "2026-01-01",
      until: "2026-02-01",
    });
    expect(brought).toMatchObject({ rows: 100, may_have_more: true });
  });

  it("brings their calendar's events between two dates", async () => {
    const brought = await run({
      source: "calendar",
      since: "2026-01-01",
      until: "2026-03-01",
    });
    expect(brought).toMatchObject({ brought: true, rows: 2 });
  });

  it("does nothing outside a job, and asks for words to find contacts by", async () => {
    const outside = await bringConnectorData.execute(
      input({ source: "mail" }),
      toolContextFor()
    );
    expect(outside).toMatchObject({ brought: false });
    expect(await run({ source: "contacts" })).toMatchObject({ brought: false });
  });
});
