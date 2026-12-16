/**
 * Files into a code job's machine and back out (decisions HX14, HX16, HX17), through the real
 * blob store and the real media readers, with the database and the machine faked at their edges:
 * - their file comes in exactly as they sent it, found only through the job's own row (S-LEAK-5);
 * - a file that changed in the store never comes in, and nothing is left of it;
 * - what goes back is read in place first, and anything that runs or reaches out is refused;
 * - every hand-back is a version of its name, and an earlier one comes back exactly as it was.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localFsDefinition } from "@adapters/blob/local-fs/definition";
import { localMediaDefinition } from "@adapters/media/local-media/definition";
import { originalFormatOf } from "@core/media/originals";
import type { EvidenceItem } from "@core/orchestration/report";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import type { MediaPort } from "@core/ports/media";
import type { createMadeFile } from "@db/services/files";
import type { keptMadeFiles } from "@db/services/file-versions";
import type { readTask } from "@db/services/tasks";
import { codeJob, jobContext } from "@tests/helpers/code-job";
import type { CodeJobRow } from "@tests/helpers/code-job";
import { fakeMachine, onMachine } from "@tests/helpers/fake-machine";
import { simplePdf } from "@tests/helpers/simple-pdf";
import { toolContextFor } from "@tests/helpers/tool-context";
import { keepTheirOriginals } from "@agent/lib/media/originals";
import { oneResult } from "@agent/subagents/code-agent/lib/final";
import type { recordEvidence } from "@agent/lib/orchestration/worker";

type MadeRow = Awaited<ReturnType<typeof keptMadeFiles>>[number] & {
  readonly conversationId: string;
};

interface State {
  made: MadeRow[];
  evidence: EvidenceItem[];
  reads: number;
  stack: { readonly blob: BlobPort; readonly media: MediaPort } | undefined;
  task: CodeJobRow | undefined;
  /** Whether a made file fits in their workspace (HX171), and what was asked of it. */
  room: { fits: boolean; words?: string };
  roomAsked: { bytes?: number; files?: number }[];
  /** The record's rows: which kept file reached which job, written before a byte (SF19). */
  recorded: { folder: string; way: string; machineFiles: number }[];
  /** Whether the record can be written. */
  recordFails: boolean;
}

const state = vi.hoisted((): State => ({
  made: [],
  evidence: [],
  reads: 0,
  stack: undefined,
  task: undefined,
  room: { fits: true },
  roomAsked: [],
  recorded: [],
  recordFails: false,
}));

/**
 * Whose each conversation is (HX160): the job's person has the job's chat and one on another
 * channel, which are one workspace; the third is someone else's.
 */
const owners = vi.hoisted(
  () =>
    new Map([
      ["0b0e1f6e-3c3a-4f6f-8c2e-9a1d2b3c4d5e", "user-1"],
      ["5a5a5a5a-0000-4000-8000-000000000000", "user-1"],
      ["9f9f9f9f-0000-4000-8000-000000000000", "user-2"],
    ])
);

// The composition's telemetry is outside these tests: what they check is what the tools do.
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));
vi.mock("@db", () => ({ db: {} }));
// What they chose to keep is the rights layer's (RR13, RR14), read from the database; these keep
// files for someone who chose nothing and is not in incognito.
vi.mock("@agent/lib/rights/keeping", () => ({
  whatTheyKeep: () => Promise.resolve({ anything: true, recordings: true }),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: (...[, id]: Parameters<typeof readTask>) =>
    Promise.resolve(state.task?.id === id ? state.task : undefined),
  evidenceOfTask: () => Promise.resolve(state.evidence),
}));
vi.mock("@db/services/file-versions", () => ({
  keptMadeFiles: (...[, conversationId]: Parameters<typeof keptMadeFiles>) =>
    Promise.resolve(
      state.made
        .filter(
          (row) => row.conversationId === conversationId && row.kind !== "page"
        )
        .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    ),
}));
vi.mock("@db/services/workspace", () => ({
  personOfConversation: (...[, id]: [object, string]) => {
    const userId = owners.get(id);
    return Promise.resolve(
      userId === undefined
        ? undefined
        : { userId, market: "in", inGroup: false }
    );
  },
  directConversationsOf: (
    ...[, input]: [object, { readonly userId: string }]
  ) =>
    Promise.resolve(
      [...owners]
        .filter(([, userId]) => userId === input.userId)
        .map(([id]) => ({ id, channel: "telegram", createdAt: new Date(0) }))
    ),
  madeFilesOfConversations: (
    ...[, input]: [object, { readonly conversationIds: readonly string[] }]
  ) =>
    Promise.resolve(
      state.made
        .filter(
          (row) =>
            input.conversationIds.includes(row.conversationId) &&
            row.kind !== "page"
        )
        .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    ),
  projectsOfConversations: () => Promise.resolve([]),
  codeJobsOfProjects: () => Promise.resolve([]),
  keepMadeFileUntil: () => Promise.resolve(true),
}));
vi.mock("@db/services/compute-projects", () => ({
  touchProject: () => Promise.resolve(),
  noteJobFiles: (
    ...[, rows]: [object, readonly { folder: string; way: string }[]]
  ) => {
    if (state.recordFails) return Promise.reject(new Error("record down"));
    // How many files the machine held when the row went down: none of this one yet.
    for (const row of rows) {
      state.recorded.push({
        folder: row.folder,
        way: row.way,
        machineFiles: machine.files.size,
      });
    }
    return Promise.resolve();
  },
}));
vi.mock("@db/services/files", () => ({
  createMadeFile: (...[, input]: Parameters<typeof createMadeFile>) => {
    const row: MadeRow = {
      id: input.id,
      conversationId: input.conversationId,
      name: input.name,
      title: input.title,
      kind: input.kind,
      format: input.format,
      mediaType: input.mediaType,
      bytes: input.bytes,
      blobKey: input.blobKey,
      taskId: input.taskId ?? null,
      createdAt: new Date(Date.now() + state.made.length),
      expiresAt: input.expiresAt,
      // Made here, so no one else's (A3).
      receivedFromUserId: null,
    };
    state.made.push(row);
    return Promise.resolve({ row, token: undefined });
  },
  markMadeFileSent: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (...[, item]: Parameters<typeof recordEvidence>) => {
    const id = `e${String(state.evidence.length + 1)}`;
    state.evidence.push({ ...item, id });
    return Promise.resolve(id);
  },
  noteWorkerRead: () => {
    state.reads += 1;
    return Promise.resolve(true);
  },
}));
vi.mock("@agent/lib/compute/workspace/quota", () => ({
  workspaceRoom: (input: { adding: { bytes?: number; files?: number } }) => {
    state.roomAsked.push(input.adding);
    return Promise.resolve(state.room);
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: state.stack,
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
    }),
}));

const { default: bringFile } =
  await import("@agent/subagents/code-agent/tools/bring_file");
const { default: handBackFile } =
  await import("@agent/subagents/code-agent/tools/hand_back_file");

const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const text = (value: string) => new TextEncoder().encode(value);
const task = codeJob();

let root: string;
let machine: ReturnType<typeof fakeMachine>;

const context = () => onMachine(jobContext(task), machine);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hand-back-"));
  state.made = [];
  state.evidence = [];
  state.reads = 0;
  state.recorded = [];
  state.recordFails = false;
  state.task = task;
  state.room = { fits: true };
  state.roomAsked = [];
  state.stack = {
    blob: localFsDefinition.create({
      env: { BLOB_LOCAL_DIR: root },
      fetch: () => Promise.reject(new Error("no network")),
      now: Date.now,
      routeFor: () => ({ model: "unused" }),
    }),
    media: localMediaDefinition.create({
      env: {},
      fetch: () => Promise.reject(new Error("no network")),
      now: Date.now,
      routeFor: () => ({ model: "unused" }),
    }),
  };
  machine = fakeMachine();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function keep(
  bytes: Uint8Array,
  name: string,
  conversationId = task.conversationId
) {
  const store = state.stack?.blob;
  if (!store) throw new Error("no store");
  const kept = await keepTheirOriginals(
    [{ index: 0, bytes, format: originalFormatOf(bytes, { name }) }],
    { conversationId },
    store,
    ctl
  );
  const [file] = kept.kept;
  if (!file) throw new Error("not kept");
  return file;
}

function workbook(formulaCell: string, extra: Record<string, Uint8Array> = {}) {
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
    ),
    "xl/workbook.xml": strToU8(
      '<workbook xmlns:r="r"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>'
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<worksheet><sheetData><row r="1"><c r="A1"><v>2</v></c><c r="B1"><v>3</v></c>${formulaCell}</row></sheetData></worksheet>`
    ),
    ...extra,
  });
}

const bring = (input: Parameters<typeof bringFile.execute>[0]) =>
  oneResult(bringFile.execute(input, context()));
const handBack = (input: Parameters<typeof handBackFile.execute>[0]) =>
  oneResult(handBackFile.execute(input, context()));

describe("bring_file", () => {
  it("does nothing outside a job", async () => {
    const outside = await bringFile.execute({}, toolContextFor());
    expect(outside).toMatchObject({ brought: false });
  });

  it("lists their kept files, and brings one in byte for byte, with its hash on the record", async () => {
    const csv = text("date,amount\n2026-01-01,4\n");
    const file = await keep(csv, "export.csv");
    const listed = await bring({});
    expect(JSON.stringify(listed)).toContain(file.name);
    const brought = await bring({ name: file.name });
    expect(brought).toMatchObject({
      brought: true,
      path: `/workspace/in/${file.name}`,
      sha256: file.sha256,
    });
    expect(
      Buffer.from(machine.files.get(`/workspace/in/${file.name}`) ?? [])
    ).toEqual(Buffer.from(csv));
    expect(state.evidence[0]).toMatchObject({
      kind: "file_readback",
      source: "bring_file",
    });
    expect(state.evidence[0]?.text).toContain(
      createHash("sha256").update(csv).digest("hex")
    );
    // What came in is someone's file: the job has read something from here on.
    expect(state.reads).toBe(1);
    // On the record before a byte went in, so a forget of it finds this job (SF19).
    expect(state.recorded).toEqual([
      { folder: file.folder, way: "brought", machineFiles: 0 },
    ]);
  });

  it("brings nothing in when the record of it cannot be written (SF19)", async () => {
    const file = await keep(text("date,amount\n2026-01-01,4\n"), "export.csv");
    state.recordFails = true;
    const brought = await bring({ name: file.name });
    expect(brought).toMatchObject({ brought: false });
    expect(machine.files.size).toBe(0);
    expect(state.evidence).toEqual([]);
  });

  it("brings in a file they sent on another chat of theirs, by its name or its ref (HX160)", async () => {
    const elsewhere = await keep(
      text("date,amount\n2026-02-01,7\n"),
      "february.csv",
      "5a5a5a5a-0000-4000-8000-000000000000"
    );
    const listed = await bring({});
    const ref =
      "kept" in listed
        ? listed.kept.find((item) => item.name === elsewhere.name)?.ref
        : undefined;
    expect(ref).toMatch(/^ws_[0-9a-f]{32}$/u);
    const byName = await bring({ name: elsewhere.name });
    expect(byName).toMatchObject({ brought: true, sha256: elsewhere.sha256 });
    const byRef = await bring({ ref });
    expect(byRef).toMatchObject({ brought: true, name: elsewhere.name });
  });

  it("never reaches another person's file, whatever name or ref it is given", async () => {
    const other = await keep(
      text("secret,1\n"),
      "other.csv",
      "9f9f9f9f-0000-4000-8000-000000000000"
    );
    const brought = await bring({ name: other.name });
    expect(brought).toMatchObject({ brought: false });
    expect(machine.files.size).toBe(0);
  });

  it("refuses a file whose bytes changed in the store, and leaves nothing of it behind", async () => {
    const file = await keep(text("date,amount\n2026-01-01,4\n"), "export.csv");
    await state.stack?.blob.put(
      `${file.folder}/b`,
      text("date,amount\n2026-01-01,4000\n"),
      {},
      ctl
    );
    const brought = await bring({ name: file.name });
    expect(brought).toMatchObject({ brought: false });
    expect("message" in brought && brought.message).toContain(
      "not the one they sent"
    );
    expect(machine.files.size).toBe(0);
  });
});

describe("hand_back_file", () => {
  it("takes only files under /workspace/out", async () => {
    machine.files.set("/workspace/in/x.csv", text("a\n"));
    const refused = await handBack({
      path: "/workspace/in/x.csv",
      title: "x",
    });
    expect(refused).toMatchObject({ handed_back: false });
    const sneaky = await handBack({
      path: "/workspace/out/../in/x.csv",
      title: "x",
    });
    expect(sneaky).toMatchObject({ handed_back: false });
  });

  it("hands back a calculated workbook, read back, as version 1 and then 2 of its name", async () => {
    machine.files.set(
      "/workspace/out/budget.xlsx",
      workbook('<c r="C1"><f>SUM(A1:B1)</f><v>5</v></c>')
    );
    const first = await handBack({
      path: "/workspace/out/budget.xlsx",
      title: "Budget",
    });
    expect(first).toMatchObject({
      handed_back: true,
      name: "budget.xlsx",
      version: 1,
      of: 1,
    });
    expect(state.made[0]).toMatchObject({
      kind: "document",
      taskId: task.rootId,
    });
    const readBack = state.evidence.find(
      (item) => item.source === "hand_back_file"
    );
    expect(readBack?.text).toContain("1 formulas, each proved safe or theirs");
    machine.files.set(
      "/workspace/out/budget.xlsx",
      workbook('<c r="C1"><f>B1-A1</f><v>1</v></c>')
    );
    const second = await handBack({
      path: "/workspace/out/budget.xlsx",
      title: "Budget",
    });
    expect(second).toMatchObject({ handed_back: true, version: 2, of: 2 });
  });

  it("undoes a change by handing an earlier version back exactly as it was, with no machine", async () => {
    const v1 = workbook('<c r="C1"><f>SUM(A1:B1)</f><v>5</v></c>');
    machine.files.set("/workspace/out/budget.xlsx", v1);
    const first = await handBack({
      path: "/workspace/out/budget.xlsx",
      title: "Budget",
    });
    machine.files.set(
      "/workspace/out/budget.xlsx",
      workbook('<c r="C1"><f>B1-A1</f><v>1</v></c>')
    );
    await handBack({
      path: "/workspace/out/budget.xlsx",
      title: "Budget",
    });
    machine.files.clear();
    if (!("file_id" in first)) throw new Error("not handed back");
    const undone = await handBack({
      version: first.file_id,
      title: "Budget, as before",
    });
    expect(undone).toMatchObject({ handed_back: true, version: 3, of: 3 });
    const bytes = await state.stack?.blob.get(
      state.made[2]?.blobKey ?? "",
      ctl
    );
    expect(Buffer.from(bytes ?? [])).toEqual(Buffer.from(v1));
  });

  it.each([
    [
      "a workbook with macros",
      "budget.xlsx",
      () => workbook("", { "xl/vbaProject.bin": new Uint8Array([1]) }),
      "macro",
    ],
    [
      "a formula that fetches from the web",
      "budget.xlsx",
      () =>
        workbook(
          '<c r="C1"><f>WEBSERVICE("https://x.example")</f><v>1</v></c>'
        ),
      "formula_not_proved",
    ],
    [
      "formulas never calculated",
      "budget.xlsx",
      () => workbook('<c r="C1"><f>SUM(A1:B1)</f></c>'),
      "formula_not_calculated",
    ],
    [
      "a CSV cell a spreadsheet would run",
      "totals.csv",
      () => text('name,link\nAcme,"=HYPERLINK(""https://x.example"")"\n'),
      "csv_formula",
    ],
    [
      "a PDF that runs a script on opening",
      "report.pdf",
      () =>
        new Uint8Array(
          Buffer.from(
            "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /OpenAction << /S /JavaScript /JS (1) >> >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
            "latin1"
          )
        ),
      "pdf_javascript",
    ],
    [
      "a web page",
      "page.html",
      () => text("<!doctype html><html><script>x</script></html>"),
      "format_not_allowed",
    ],
    [
      "a card number in full",
      "notes.txt",
      () => text("Card on file: 4242 4242 4242 4242, exp 12/30"),
      "card_data",
    ],
  ])("refuses %s", async (_what, name, bytes, why) => {
    machine.files.set(`/workspace/out/${name}`, bytes());
    const refused = await handBack({
      path: `/workspace/out/${name}`,
      title: "x",
    });
    expect(refused).toMatchObject({ handed_back: false, why });
    expect(state.made).toEqual([]);
  });

  it("keeps a formula that was theirs word for word, when told what it was made from", async () => {
    const theirs = workbook('<c r="C1"><f>INDIRECT("A1")</f><v>2</v></c>');
    const original = await keep(theirs, "theirs.xlsx");
    machine.files.set(
      "/workspace/out/theirs.xlsx",
      workbook(
        '<c r="C1"><f>INDIRECT("A1")</f><v>2</v></c><c r="D1"><f>C1*2</f><v>4</v></c>'
      )
    );
    const refusedWithout = await handBack({
      path: "/workspace/out/theirs.xlsx",
      title: "Theirs",
    });
    expect(refusedWithout).toMatchObject({
      handed_back: false,
      why: "formula_not_proved",
    });
    const kept = await handBack({
      path: "/workspace/out/theirs.xlsx",
      title: "Theirs",
      made_from: original.name,
    });
    expect(kept).toMatchObject({ handed_back: true });
    // Their file went into in/ to compare with, on the record before it did (SF19).
    const inMachine = `/workspace/in/${original.name}`;
    expect(machine.files.has(inMachine)).toBe(true);
    expect(state.recorded).toEqual([
      expect.objectContaining({ folder: original.folder, way: "compared" }),
    ]);
  });

  it("hands their own file back unchanged only once it is on the record, which a forget of it reads (SF24)", async () => {
    const csv = text("date,amount\n2026-01-01,4\n");
    const original = await keep(csv, "export.csv");
    const handed = await handBack({ original: original.name, title: "Yours" });
    expect(handed).toMatchObject({ handed_back: true });
    expect(state.recorded).toEqual([
      expect.objectContaining({ folder: original.folder, way: "handed" }),
    ]);
    expect(state.made).toHaveLength(1);
    // No record, no copy: the made file a forget could not find is never kept.
    state.recordFails = true;
    state.recorded = [];
    const refused = await handBack({ original: original.name, title: "Yours" });
    expect(refused).toMatchObject({ handed_back: false });
    expect(state.made).toHaveLength(1);
  });

  it("sends a picture as a picture, and a PDF with its pages read back", async () => {
    machine.files.set(
      "/workspace/out/chart.png",
      new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48,
        0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0,
      ])
    );
    expect(
      await handBack({
        path: "/workspace/out/chart.png",
        title: "Chart",
      })
    ).toMatchObject({
      handed_back: true,
      goes_as: "a picture",
    });
    expect(state.made[0]?.kind).toBe("image");
    machine.files.set(
      "/workspace/out/report.pdf",
      simplePdf({ pages: [["Total: 1,234.50"]] })
    );
    expect(
      await handBack({
        path: "/workspace/out/report.pdf",
        title: "Report",
      })
    ).toMatchObject({
      handed_back: true,
      goes_as: "a file",
    });
    expect(state.evidence.at(-1)?.text).toContain("Total: 1,234.50");
    // Each was asked of their workspace's quota, at its own size.
    expect(state.roomAsked).toEqual([
      { bytes: 29, files: 1 },
      {
        bytes: simplePdf({ pages: [["Total: 1,234.50"]] }).byteLength,
        files: 1,
      },
    ]);
  });

  it("keeps nothing when their workspace is full, and says so in fixed words (HX171)", async () => {
    state.room = {
      fits: false,
      words: "Their workspace is full (20 GB).",
    };
    machine.files.set(
      "/workspace/out/report.pdf",
      simplePdf({ pages: [["Total: 1,234.50"]] })
    );
    expect(
      await handBack({ path: "/workspace/out/report.pdf", title: "Report" })
    ).toEqual({
      handed_back: false,
      message: "Their workspace is full (20 GB).",
    });
    expect(state.made).toEqual([]);
  });

  it("refuses a made picture that still carries camera data, and says how to save it without", async () => {
    // A JPEG whose first segment is an EXIF block, as a camera writes one.
    const exif = new TextEncoder().encode("Exif\0\0MM\0*");
    machine.files.set(
      "/workspace/out/photo.jpg",
      new Uint8Array([
        0xff,
        0xd8,
        0xff,
        0xe1,
        0,
        exif.byteLength + 2,
        ...exif,
        0xff,
        0xc0,
        0,
        17,
        8,
        0,
        2,
        0,
        2,
        3,
        1,
        0x22,
        0,
        2,
        0x11,
        1,
        3,
        0x11,
        1,
        0xff,
        0xd9,
      ])
    );
    expect(
      await handBack({ path: "/workspace/out/photo.jpg", title: "Photo" })
    ).toMatchObject({ handed_back: false, why: "picture_metadata" });
    expect(state.made).toEqual([]);
  });
});
