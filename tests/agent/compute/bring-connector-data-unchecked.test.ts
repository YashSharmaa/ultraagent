/**
 * What the code worker is handed that no screen read, or that the screen left out, is said (SBD4,
 * SBD5; the outside review of 2026-12-08, part B findings 3 and 4). `bring_connector_data` wrote
 * their calendar's events and their PDFs, Office files and pictures into the machine with no word
 * that nothing read them, dropped the screen's note on mail it could not read, and left out a text
 * attachment the screen held or could not read whole with nothing said. A fake screen at its edge
 * (clean, held, late, off); made-up mail and events.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { withConnectedAccount } from "@agent/lib/google-workspace/client";
import type * as ScreenModule from "@agent/lib/messaging/screen";
import { oneResult } from "@agent/subagents/code-agent/lib/final";
import { codeJob, jobContext } from "@tests/helpers/code-job";
import { fakeMachine, onMachine } from "@tests/helpers/fake-machine";

interface State {
  /** How the fake screen answers each whole text (WGD3). */
  mail: "clean" | "late" | "off";
  /** How it answers the text attachment. */
  attachment: "clean" | "held" | "cut" | "late";
  /** The attachments each mail carries, by name. */
  files: readonly string[];
  /** Calls to say what no screen reads here. */
  unread: number;
  /** Their calendar and contacts have nothing in the range or under the name asked. */
  empty: boolean;
}
const state = vi.hoisted((): State => ({
  mail: "clean",
  attachment: "clean",
  files: [],
  unread: 0,
  empty: false,
}));

const task = codeJob();
const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
const csv = new TextEncoder().encode("item,amount\npaper,41\n");
const lateNote = "This text could not be checked just now.";
const uncheckedNote = "Nothing read this for instructions.";

const stack = {
  mail: {
    search: () =>
      Promise.resolve([
        {
          id: "m1",
          threadId: "t1",
          from: "billing@vendor.example",
          to: "me@example.com",
          subject: "Invoice",
          date: "2026-12-01",
          messageId: undefined,
          snippet: "Invoice attached",
          labels: ["INBOX"],
        },
      ]),
    readThread: () =>
      Promise.resolve({
        id: "t1",
        messages: [
          {
            id: "m1",
            threadId: "t1",
            from: undefined,
            to: undefined,
            subject: undefined,
            date: undefined,
            messageId: undefined,
            snippet: "",
            labels: [],
            body: "",
            attachments: state.files.map((filename, at) => ({
              attachmentId: `a${String(at)}`,
              filename,
              size: 64,
            })),
          },
        ],
      }),
    readAttachment: ({ attachmentId }: { attachmentId: string }) =>
      Promise.resolve(
        state.files[Number(attachmentId.slice(1))]?.endsWith(".csv") === true
          ? csv
          : pdf
      ),
  },
  calendar: {
    listEvents: ({ timeMin }: { timeMin: string }) =>
      Promise.resolve(
        state.empty
          ? []
          : [
              {
                id: `e-${timeMin}`,
                summary: "Board meeting",
                start: timeMin,
                end: timeMin,
                location: undefined,
                description: "Agenda attached",
                attendees: ["a@example.com"],
                organizer: undefined,
                status: "confirmed",
              },
            ]
      ),
  },
  contacts: {
    search: () =>
      Promise.resolve(
        state.empty
          ? []
          : [{ name: "Maya Chen", emails: ["maya@example.com"], phones: [] }]
      ),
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
  recordEvidence: () => Promise.resolve("e1"),
  noteWorkerRead: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: { blob: {} },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/compute/snapshot", () => ({
  noteAccountDataInProject: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  withConnectedAccount: (
    ...[, , , , execute]: Parameters<typeof withConnectedAccount>
  ) =>
    execute(
      // SAFETY: the account's ports as this tool calls them.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A fake of the ports read here.
      stack as never,
      { accessToken: "never-seen" },
      { market: "in", signal: new AbortController().signal }
    ),
}));
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<typeof ScreenModule>()),
  screenedWhole: (
    ...[, text]: Parameters<typeof ScreenModule.screenedWhole>
  ) => {
    if (text.includes("item,amount")) {
      return Promise.resolve(
        state.attachment === "held"
          ? { status: "injected", note: "held", upTo: text.length }
          : state.attachment === "cut"
            ? { status: "unscreened", note: lateNote, upTo: 4 }
            : state.attachment === "late"
              ? { status: "unscreened", note: lateNote, upTo: text.length }
              : { status: "clean", note: undefined, upTo: text.length }
      );
    }
    return Promise.resolve(
      state.mail === "late"
        ? { status: "unscreened", note: lateNote, upTo: text.length }
        : state.mail === "off"
          ? { status: undefined, note: uncheckedNote, upTo: text.length }
          : { status: "clean", note: undefined, upTo: text.length }
    );
  },
  unreadHandedOn: () => {
    state.unread += 1;
    return Promise.resolve(uncheckedNote);
  },
}));

const { default: bringConnectorData } =
  await import("@agent/subagents/code-agent/tools/bring_connector_data");

type BringInput = Parameters<typeof bringConnectorData.execute>[0];

async function run(given: Partial<BringInput> & Pick<BringInput, "source">) {
  const result = await oneResult(
    bringConnectorData.execute(
      { account: "google", attachments: false, ...given },
      onMachine(jobContext(task), fakeMachine())
    )
  );
  return JSON.stringify(result);
}

beforeEach(() => {
  state.mail = "clean";
  state.attachment = "clean";
  state.files = [];
  state.unread = 0;
  state.empty = false;
});

describe("the code worker is told what no screen read (SBD4)", () => {
  it("their calendar's events: brought, and said to be unchecked", async () => {
    const said = await run({
      source: "calendar",
      since: "2026-12-01",
      until: "2026-12-20",
    });
    expect(said).toContain(uncheckedNote);
    expect(said).toContain("the events' words");
    expect(state.unread).toBe(1);
  });

  it("their contacts: brought, and said to be unchecked", async () => {
    const said = await run({ source: "contacts", query: "Maya" });
    expect(said).toContain(uncheckedNote);
    expect(said).toContain("the contacts' names");
  });

  it("a PDF attached to mail the screen passed: brought, and said to be unchecked", async () => {
    state.files = ["invoice.pdf"];
    const said = await run({
      source: "mail",
      query: "invoice",
      attachments: true,
    });
    expect(said).toContain('"attachments":1');
    expect(said).toContain(uncheckedNote);
    expect(said).toContain("not plain text");
  });

  it("mail the screen could not read goes on with the screen's note (was dropped)", async () => {
    state.mail = "late";
    const said = await run({ source: "mail", query: "invoice" });
    expect(said).toContain(lateNote);
  });

  it("mail no screen read here goes on with its note", async () => {
    state.mail = "off";
    const said = await run({ source: "mail", query: "invoice" });
    expect(said).toContain(uncheckedNote);
  });

  it("mail the screen passed with nothing beside it says nothing of the kind", async () => {
    const said = await run({ source: "mail", query: "invoice" });
    expect(said).not.toContain(lateNote);
    expect(said).not.toContain(uncheckedNote);
    expect(said).not.toContain("left_out");
  });
});

describe("a text attachment left out is said (SBD5)", () => {
  it("held by the screen: left out, and the worker told why", async () => {
    state.files = ["items.csv"];
    state.attachment = "held";
    const said = await run({
      source: "mail",
      query: "invoice",
      attachments: true,
    });
    expect(said).toContain('"attachments":0');
    expect(said).toContain(
      "1 text attachments gave instructions to an assistant and were left out"
    );
  });

  it("not read whole in time: left out, and the worker told it can be brought again", async () => {
    state.files = ["items.csv"];
    state.attachment = "cut";
    const said = await run({
      source: "mail",
      query: "invoice",
      attachments: true,
    });
    expect(said).toContain('"attachments":0');
    expect(said).toContain("could not be checked whole just now");
  });

  it("read whole but late (the guard did not answer in time): brought, and the worker told it is unchecked (cold check)", async () => {
    state.files = ["items.csv"];
    state.attachment = "late";
    const said = await run({
      source: "mail",
      query: "invoice",
      attachments: true,
    });
    expect(said).toContain('"attachments":1');
    expect(said).toContain(lateNote);
    expect(said).toContain("text attachments the screen could not finish");
  });

  it("read clean: brought, with nothing said of it", async () => {
    state.files = ["items.csv"];
    const said = await run({
      source: "mail",
      query: "invoice",
      attachments: true,
    });
    expect(said).toContain('"attachments":1');
    expect(said).not.toContain("left out");
    expect(said).not.toContain(uncheckedNote);
  });
});

// Open item 2 of the round's cold check (SBD11): the hand-on notes the session unscreened, so a
// later commit asks, only where it really carried words no screen read. Nothing brought, or only
// mail and text the screen read clean, notes nothing, so a founder's next ask goes as before.
describe("the session is noted only where outside words no screen read went in (SBD11)", () => {
  it("an empty calendar range and no contact found: nothing said unchecked, nothing noted", async () => {
    state.empty = true;
    const events = await run({
      source: "calendar",
      since: "2026-12-01",
      until: "2026-12-20",
    });
    const people = await run({ source: "contacts", query: "Nobody" });
    expect(events).not.toContain(uncheckedNote);
    expect(people).not.toContain(uncheckedNote);
    expect(state.unread).toBe(0);
  });

  it("mail and a text attachment the screen read clean: nothing noted", async () => {
    state.files = ["items.csv"];
    await run({ source: "mail", query: "invoice", attachments: true });
    expect(state.unread).toBe(0);
  });

  it("events, contacts and a PDF, each with words no screen read: noted once each", async () => {
    await run({ source: "calendar", since: "2026-12-01", until: "2026-12-20" });
    await run({ source: "contacts", query: "Maya" });
    state.files = ["invoice.pdf"];
    await run({ source: "mail", query: "invoice", attachments: true });
    expect(state.unread).toBe(3);
  });
});
