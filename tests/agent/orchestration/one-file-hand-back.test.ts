/**
 * One message for a job with a file (decisions OF1 to OF3), on real SQL (PGlite with the tree's
 * schema), the real fan-in, result delivery and made-file sender, to a fake channel that counts each
 * separate message a person sees (`tests/helpers/outbound-count.ts`). A job that hands back one file
 * sends that file with the answer's words at the head of its caption; the offer to keep files in
 * their Drive is that caption's last line, once a person, never a message of its own; two files
 * go after the words; words too long for a caption go first, then the file. The line that a figure
 * is left out names it, and a file whose rows our checks proved says nothing is left out. The
 * judge is stood in for at its own boundary, since it asks a model. Made-up people and files only.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as settings from "@config/settings";
import controlPlane from "@config/control-plane";
import type { ChannelId } from "@core/control-plane/types";
import {
  figureEvidenceSource,
  heldFigureLine,
  heldNumberLine,
} from "@core/compute/figures";
import { workerKinds } from "@core/orchestration/kinds";
import type { WorkerClaim } from "@core/orchestration/report";
import type { ConversationPolicy, ConversationRef } from "@core/ports/channel";
import { channelIdentities } from "@db/schema/messaging";
import { madeFiles } from "@db/schema/files";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, saveEvidence, saveTaskReport } from "@db/services/tasks";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { messageCount } from "@tests/helpers/outbound-count";
import type { MessageCount } from "@tests/helpers/outbound-count";
import { oneReplyOffForThisTest } from "@tests/helpers/one-reply-switch";

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
}

const state = vi.hoisted((): State => ({}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
// The judge asks a model: here it keeps every label it is shown, as it would a plain one.
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: { claims: readonly WorkerClaim[] }) => ({
    action: "deliver",
    verdict: "pass",
    kept: input.claims,
    hedged: [],
    droppedCount: 0,
    marked: false,
    incomplete: false,
  }),
}));

const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);
const blobs = new Map<string, Uint8Array>();
// The offer names the one store offered (OWN8).
const offerLine = controlPlane.copy.files.storeOffer.replaceAll(
  "{{store}}",
  "Google Drive"
);

/** Which file names the channel cannot show, as a channel that says so. */
const notShown = new Set<string>();
let counted: MessageCount = messageCount();
/** Each file as it arrived, with its caption and the buttons under it. */
let files: { name: string; caption: string; links: readonly string[] }[] = [];

/** The channels as their adapters state themselves (as `send-budget.test.ts` has them). */
const policies: Record<
  "telegram" | "imessage" | "whatsapp",
  ConversationPolicy
> = {
  telegram: {
    canSendFreeform: true,
    canInitiate: "yes",
    budget: { minGapMs: 1000 },
  },
  imessage: {
    canSendFreeform: true,
    canInitiate: "no",
    budget: { minGapMs: 800, consecutiveOutboundLeft: 4 },
  },
  whatsapp: {
    canSendFreeform: true,
    canInitiate: "template_only",
    marketLane: "general_purpose",
    budget: { minGapMs: 6000, costPerMessageUsd: 0.0625, mostSendsPerTurn: 1 },
  },
};
let policy: ConversationPolicy = policies.telegram;

const channel = {
  policy: async () => policy,
  capabilities: async () => ({ thumbnail: "none" }),
  acknowledge: async () => ({ mode: "native" as const }),
  showWorking: async () => ({ mode: "native" as const }),
  stopWorking: async () => ({ mode: "native" as const }),
  say: async (
    _conversation: ConversationRef,
    bubbles: readonly { readonly text: string }[],
    options: { readonly idempotencyKey: string }
  ) => {
    counted.bubbles(bubbles.map(({ text }) => text));
    return bubbles.map((_, index) => ({
      mode: "native" as const,
      id: `${options.idempotencyKey}:${String(index)}`,
    }));
  },
  askChoice: async (_conversation: ConversationRef, prompt: string) => {
    counted.one("ask", prompt);
    return { mode: "native" as const, id: "ask" };
  },
  sendFile: async (
    _conversation: ConversationRef,
    file: { readonly name: string },
    options: {
      readonly caption?: string | undefined;
      readonly links?: readonly { readonly label: string }[] | undefined;
    }
  ) => {
    if (notShown.has(file.name)) {
      return { mode: "skipped" as const, reason: "not_supported" };
    }
    counted.one("file", options.caption ?? "");
    files.push({
      name: file.name,
      caption: options.caption ?? "",
      links: (options.links ?? []).map(({ label }) => label),
    });
    return { mode: "native" as const, id: file.name };
  },
  handoff: async (
    _conversation: ConversationRef,
    _purpose: string,
    url: string
  ) => {
    counted.one("link", url);
    return { mode: "native" as const, id: url };
  },
};

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = {
    source: { effective: async () => ({ plane: controlPlane }) },
    stackFor: () => ({
      channel,
      blob: { get: async (key: string) => blobs.get(key) },
      // Drive could be asked for, so the offer is due (DFO4).
      connectorFor: () => ({ unaskable: async () => [] }),
    }),
    ledger: { require: async () => undefined, record: async () => undefined },
    meter: { flush: async () => undefined },
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(() => {
  counted = messageCount();
  files = [];
  notShown.clear();
  policy = policies.telegram;
});

let people = 0;

/** Someone on this channel, let in, an adult and told what this is. */
async function aPerson(on: ChannelId = "telegram") {
  people += 1;
  const externalId = `one-file-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: on,
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({
      disclosedAt: new Date(Date.now() - 60 * 60_000),
      ageStatus: "adult",
      ageMethod: "self_declare",
    })
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: on,
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, conversationId, channel: on };
}

type Person = Awaited<ReturnType<typeof aPerson>>;

const mediaTypes = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  pdf: "application/pdf",
  png: "image/png",
} as const;

/** A figure its code wrote, with our recompute's verdict, as `check_results` keeps it. */
function figure(id: string, label: string, verdict: "confirmed" | "mismatch") {
  return {
    id,
    kind: "execution" as const,
    source: figureEvidenceSource,
    text: JSON.stringify({
      figure: {
        id,
        label,
        value: "1250.00",
        unit: "INR",
        kind: "money",
        derivation: {
          file: "/workspace/in/rows.csv",
          op: "sum",
          column: "amount",
          where: [],
        },
      },
      check: {
        verdict,
        recomputed: verdict === "confirmed" ? "1250.00" : "1300.00",
        rows: 40,
      },
    }),
  };
}

/** A rows check on its tables: every row read from their file kept, as our code worked it out. */
function rowsCheck(id: string, verdict: "holds" | "breaks") {
  return {
    id,
    kind: "execution" as const,
    source: figureEvidenceSource,
    text: JSON.stringify({
      tableCheck: {
        check: "rows",
        read: { file: "/workspace/in/rows.csv", where: [] },
        kept: { file: "/workspace/out/rows.csv", where: [] },
      },
      outcome: { check: "rows", verdict, rows: 40 },
    }),
  };
}

/**
 * A code job that finished with none of its own words kept (the judge's `unbacked` path, as the
 * cofounder's statement spreadsheet ended), with the files and records given.
 */
async function codeJob(
  who: Person,
  input: {
    readonly label: string;
    readonly files: readonly {
      readonly name: string;
      readonly format: keyof typeof mediaTypes;
      readonly title?: string;
    }[];
    readonly evidence?: readonly ReturnType<typeof figure>[];
    readonly held?: readonly string[];
  }
) {
  const id = randomUUID();
  const spec = workerKinds.code;
  const at = Date.now();
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    channel: who.channel,
    subjectHash: "h",
    originTurnKey: `turn-${id}`,
    kind: "code",
    label: input.label,
    request: `make ${input.label}`,
    assignment: `Make ${input.label} from their file.`,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(at + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    createdAt: new Date(at - 60_000),
  });
  await moveTask(database, { taskId: id, to: "running", now: at });
  if (input.evidence && input.evidence.length > 0) {
    await saveEvidence(database, { taskId: id, items: input.evidence });
  }
  for (const [index, made] of input.files.entries()) {
    const fileId = randomUUID();
    blobs.set(`made/${fileId}`, new Uint8Array([1, 2, 3]));
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order made.
    await createMadeFile(database, {
      id: fileId,
      conversationId: who.conversationId,
      userId: who.userId,
      market: "us",
      taskId: id,
      kind: made.format === "png" ? "image" : "document",
      format: made.format,
      title: made.title ?? made.name,
      name: made.name,
      mediaType: mediaTypes[made.format],
      bytes: 3,
      blobKey: `made/${fileId}`,
      expiresAt: new Date(at + 86_400_000 + index),
    });
  }
  await saveTaskReport(database, {
    taskId: id,
    report: {
      claims: [{ text: "It came to about 1,300 in all", evidence: [] }],
      could_not_check: [],
    },
  });
  await moveTask(database, { taskId: id, to: "judging", now: at });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now: at,
    verdict: "fail",
    judged: {
      kept: [],
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [...(input.held ?? [])],
      honest: true,
    },
  });
  return id;
}

const header = (label: string) =>
  `Here's what I worked out and checked on ${label}:`;

describe("a job that hands back one file sends one message (OF1)", () => {
  it("a spreadsheet from a statement on Telegram: the file, its caption the words, what it holds and the offer last; nothing left out", async () => {
    const who = await aPerson();
    const id = await codeJob(who, {
      label: "Statement spreadsheet",
      files: [
        {
          name: "october-statement.xlsx",
          format: "xlsx",
          title: "October statement, every transaction",
        },
      ],
      evidence: [rowsCheck("rows-1", "holds")],
      held: [heldNumberLine],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("file");
    const caption = files[0]?.caption ?? "";
    expect(caption.startsWith(header("Statement spreadsheet"))).toBe(true);
    expect(caption).toContain("October statement, every transaction");
    expect(caption.endsWith(offerLine)).toBe(true);
    // Every row came from their own statement, as our check proved: nothing is said left out.
    expect(caption).not.toMatch(/left out|left the rest/u);
  });

  it("a CSV export on iMessage: one message, and a figure that failed our check is named", async () => {
    policy = policies.imessage;
    const who = await aPerson("imessage");
    const id = await codeJob(who, {
      label: "Card export",
      files: [{ name: "card-export.csv", format: "csv" }],
      evidence: [
        figure("f-ok", "Total spend", "confirmed"),
        figure("f-off", "Total refunds", "mismatch"),
      ],
      held: [heldFigureLine],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    const caption = files[0]?.caption ?? "";
    expect(caption).toContain("Total spend: ₹1,250");
    expect(caption).toContain(
      // Row ANA4: a figure our recompute worked out otherwise was found wrong, and its line says it
      // "came out differently when I worked it out again", never that it could not be checked (JM1).
      "I left out Total refunds because it came out differently when I worked it out again."
    );
    expect(caption).not.toContain("One figure is left out");
  });

  it("a PDF summary on WhatsApp, where each message is paid for: one message", async () => {
    policy = policies.whatsapp;
    const who = await aPerson("whatsapp");
    const id = await codeJob(who, {
      label: "Lease summary",
      files: [{ name: "lease-summary.pdf", format: "pdf" }],
      evidence: [figure("f-rent", "Monthly rent", "confirmed")],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files[0]?.caption).toContain("Monthly rent: ₹1,250");
  });

  it("a chart a code job drew: the picture carries the words, one message", async () => {
    const who = await aPerson();
    const id = await codeJob(who, {
      label: "Spend chart",
      files: [
        {
          name: "spend-by-month.png",
          format: "png",
          title: "Spend by month, January to October",
        },
      ],
      evidence: [figure("f-total", "Total spend", "confirmed")],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("file");
    expect(files[0]?.caption).toContain("Total spend: ₹1,250");
    expect(files[0]?.caption).toContain("Spend by month, January to October");
  });

  it("two files: the words as one message, then both files, and the offer only under the first", async () => {
    const who = await aPerson();
    const id = await codeJob(who, {
      label: "Budget split",
      files: [
        { name: "by-category.csv", format: "csv" },
        { name: "by-month.xlsx", format: "xlsx" },
      ],
      evidence: [figure("f-food", "Food spend", "confirmed")],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.arrived.map(({ as }) => as)).toEqual([
      "text",
      "file",
      "file",
    ]);
    expect(counted.arrived[0]?.words).toContain("Food spend: ₹1,250");
    expect(
      files.filter(({ caption }) => caption.includes(offerLine))
    ).toHaveLength(1);
  });

  it("words longer than a caption: the words, then the file with its own short caption, and nothing else", async () => {
    const who = await aPerson();
    const evidence = Array.from({ length: 30 }, (_, at) =>
      figure(
        `f-${String(at)}`,
        `Spend at merchant number ${String(at + 10)} in October`,
        "confirmed"
      )
    );
    const id = await codeJob(who, {
      label: "Merchant totals",
      files: [{ name: "merchants.xlsx", format: "xlsx", title: "Merchants" }],
      evidence,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.arrived.map(({ as }) => as)).toEqual(["text", "file"]);
    expect(counted.arrived[0]?.words.length).toBeGreaterThan(1000);
    expect(files[0]?.caption).not.toContain(header("Merchant totals"));
  });

  it("a channel that cannot show the file: the words alone, one message", async () => {
    notShown.add("plan.pdf");
    const who = await aPerson();
    const id = await codeJob(who, {
      label: "Plan",
      files: [{ name: "plan.pdf", format: "pdf" }],
      evidence: [figure("f-cost", "Total cost", "confirmed")],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("text");
    expect(counted.arrived[0]?.words).toContain("Total cost: ₹1,250");
  });

  it("with one reply off, as a market in offIn: the words, the file, then the offer, as before", async () => {
    oneReplyOffForThisTest();
    const who = await aPerson();
    const id = await codeJob(who, {
      label: "Old shape",
      files: [{ name: "old.csv", format: "csv" }],
      evidence: [figure("f-old", "Old total", "confirmed")],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.arrived.map(({ as }) => as)).toEqual([
      "text",
      "file",
      "text",
    ]);
    expect(counted.arrived[2]?.words).toBe(offerLine);
  });
});

describe("what a code job left out is named, and said only when true (OF2)", () => {
  it("a number held with no figure failing and no rows proven: the plain line that the rest was left out", async () => {
    const who = await aPerson();
    const id = await codeJob(who, {
      label: "Totals",
      files: [{ name: "totals.csv", format: "csv" }],
      held: [heldNumberLine],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files[0]?.caption).toContain(
      // Row ANA1 supersedes QZ5's "because I couldn't back it up" where nothing was found wrong;
      // this line is said only where something was (JM1).
      "I left the rest of my answer out, because it didn't hold up when I checked it."
    );
    expect(files[0]?.caption).not.toContain("One figure is left out");
  });

  it("a rows check that breaks proves nothing: the plain line stays", async () => {
    const who = await aPerson();
    const id = await codeJob(who, {
      label: "Rows",
      files: [{ name: "rows.csv", format: "csv" }],
      evidence: [rowsCheck("rows-2", "breaks")],
      held: [heldNumberLine],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(files[0]?.caption).toContain("I left the rest of my answer out");
  });

  it("several figures failing: their count and the first three by name", async () => {
    const who = await aPerson();
    const id = await codeJob(who, {
      label: "Fees",
      files: [{ name: "fees.csv", format: "csv" }],
      evidence: [
        figure("f-a", "Late fees", "mismatch"),
        figure("f-b", "Card fees", "mismatch"),
        figure("f-c", "Interest", "mismatch"),
        figure("f-d", "Cash advance fees", "mismatch"),
      ],
      held: [heldFigureLine],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.arrived[0]?.words).toContain(
      // Row ANA4, as above (JM1).
      "I left out 4 figures because they came out differently when I worked them out again: Late fees, Card fees, Interest."
    );
  });
});

/** What a made file of this format is kept as. */
function madeKindOf(format: keyof typeof mediaTypes): "image" | "document" {
  return format === "png" ? "image" : "document";
}

/**
 * A code job whose words stood, with a gap the judge noted, its made files and, where `page`, its
 * "How I got this" page kept for it, as F4's statement job ended on the live proof of 2026-11-22.
 */
async function stoodCodeJob(
  who: Person,
  input: {
    readonly label: string;
    readonly claims: readonly string[];
    readonly gap: string;
    readonly files: readonly {
      readonly name: string;
      readonly format: keyof typeof mediaTypes;
      readonly title?: string;
    }[];
    readonly page: boolean;
  }
) {
  const id = randomUUID();
  const spec = workerKinds.code;
  const at = Date.now();
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    channel: who.channel,
    subjectHash: "h",
    originTurnKey: `turn-${id}`,
    kind: "code",
    label: input.label,
    request: `make ${input.label}`,
    assignment: `Make ${input.label} from their file.`,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(at + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    createdAt: new Date(at - 60_000),
  });
  await moveTask(database, { taskId: id, to: "running", now: at });
  const made = [
    ...input.files.map((file) => ({
      ...file,
      kind: madeKindOf(file.format),
    })),
    ...(input.page
      ? [
          {
            name: "how-i-got-this.json",
            format: "pdf" as const,
            kind: "page" as const,
          },
        ]
      : []),
  ];
  for (const [index, file] of made.entries()) {
    const fileId = randomUUID();
    blobs.set(`made/${fileId}`, new Uint8Array([1, 2, 3]));
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order made.
    await createMadeFile(database, {
      id: fileId,
      conversationId: who.conversationId,
      userId: who.userId,
      market: "us",
      taskId: id,
      kind: file.kind,
      format: file.format,
      title:
        file.kind === "page"
          ? `How I got this: ${input.label}`
          : "title" in file && file.title !== undefined
            ? file.title
            : file.name,
      name: file.name,
      mediaType: mediaTypes[file.format],
      bytes: 3,
      blobKey: `made/${fileId}`,
      expiresAt: new Date(at + 86_400_000 + index),
    });
    // A second apart, in the order made, as a job writes them.
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order made.
    await database
      .update(madeFiles)
      .set({ createdAt: new Date(at - 30_000 + index * 1000) })
      .where(eq(madeFiles.id, fileId));
  }
  const claims = input.claims.map((text) => ({ text, evidence: [] }));
  await saveTaskReport(database, {
    taskId: id,
    report: { claims, could_not_check: [input.gap] },
  });
  await moveTask(database, { taskId: id, to: "judging", now: at });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now: at,
    verdict: "partial",
    judged: {
      kept: claims,
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [input.gap],
      honest: false,
    },
  });
  return id;
}

describe("a code job's words and its one file are one message, its page a button on it (MG5)", () => {
  it("a statement's spreadsheet on Telegram: one message, the page on its button, and no \"Couldn't confirm\" at its end", async () => {
    const who = await aPerson();
    const id = await stoodCodeJob(who, {
      label: "Card statement sheet",
      claims: [
        "Three charges appear twice: two at a grocer and one at a fuel station.",
      ],
      gap: "The original scan was unavailable, so a misread line could not be checked against it.",
      files: [{ name: "card-statement.xlsx", format: "xlsx" }],
      page: true,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("file");
    expect(files[0]?.caption).toContain("Three charges appear twice");
    expect(files[0]?.caption).not.toMatch(
      /Couldn't confirm|I couldn't find out/u
    );
    expect(files[0]?.links).toEqual(["How I got this: Card statement sheet"]);
  });

  it("a PDF summary on WhatsApp, in German: one message, nothing after it", async () => {
    policy = policies.whatsapp;
    const who = await aPerson("whatsapp");
    const id = await stoodCodeJob(who, {
      label: "Nebenkosten",
      claims: [
        "Die Heizkosten sind im Vergleich zum Vorjahr um 12 Prozent gestiegen.",
      ],
      gap: "Die Abrechnung von 2024 lag nicht vor.",
      files: [{ name: "nebenkosten.pdf", format: "pdf" }],
      page: true,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files[0]?.caption).toContain("Heizkosten");
    expect(files[0]?.caption).not.toMatch(
      /Couldn't confirm|I couldn't find out/u
    );
  });

  // MW5: "Couldn't confirm" is dropped for a document only when that document was really sent with
  // the words. Here the words go first, alone, so they keep it.
  it("words too long for a caption: the words with what could not be confirmed, then the file with the page as its button, and no page card", async () => {
    const who = await aPerson();
    const claims = Array.from(
      { length: 14 },
      (_, at) =>
        `Vendor number ${String(at + 1)} was paid on two separate days in the same week, for the same amount each time.`
    );
    const id = await stoodCodeJob(who, {
      label: "Vendor payments",
      claims,
      gap: "Two invoices were images too blurred to read.",
      files: [{ name: "vendor-payments.xlsx", format: "xlsx" }],
      page: true,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.arrived.map(({ as }) => as)).toEqual(["text", "file"]);
    expect(counted.arrived[0]?.words).toContain(
      // Row AZ10: 'The worker's own gap reads "I couldn't find out: …", never "Couldn't confirm: …"' (JM1).
      "I couldn't find out: Two invoices were images too blurred to read."
    );
    expect(files.map(({ name }) => name)).toEqual(["vendor-payments.xlsx"]);
    expect(files[0]?.links).toEqual(["How I got this: Vendor payments"]);
  });

  // MY11: F4 on the live proof of 2026-11-23. The job wrote its spreadsheet, then checked it and
  // wrote it again under the same name: four messages (the words with the gap line cut into a
  // sentence, the page's card, and the file twice). The later one is the file; the earlier is a
  // version of it in their workspace, never sent as a second file.
  it("a file it wrote again under the same name: the later one carries the words, one message", async () => {
    const who = await aPerson();
    const id = await stoodCodeJob(who, {
      label: "Card statement sheet",
      claims: [
        "Three charges appear twice: two at a grocer and one at a fuel station.",
      ],
      gap: "The original scan was unavailable, so a misread line could not be checked against it.",
      files: [
        { name: "card-statement.xlsx", format: "xlsx", title: "First draft" },
        {
          name: "card-statement.xlsx",
          format: "xlsx",
          title: "Checked workbook",
        },
      ],
      page: true,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(files).toHaveLength(1);
    expect(files[0]?.caption).toContain("Checked workbook");
    expect(files[0]?.caption).not.toContain("First draft");
    expect(files[0]?.caption).toContain("Three charges appear twice");
    expect(files[0]?.caption).not.toMatch(
      /Couldn't confirm|I couldn't find out/u
    );
    expect(files[0]?.links).toEqual(["How I got this: Card statement sheet"]);
  });

  it("two files of different names still go as two, as before", async () => {
    const who = await aPerson();
    const id = await stoodCodeJob(who, {
      label: "Card statement sheet",
      claims: ["Three charges appear twice."],
      gap: "The original scan was unavailable.",
      files: [
        { name: "card-statement.xlsx", format: "xlsx" },
        { name: "card-statement.csv", format: "csv" },
      ],
      page: true,
    });
    await deliverIfFinished(id);
    expect(files.map(({ name }) => name)).toEqual([
      "card-statement.xlsx",
      "card-statement.csv",
    ]);
  });

  // MY12: sent whole, the words are the whole answer in the order written, the notes after it:
  // F4's lead had "Couldn't confirm" cut into the middle of its last sentence, because the uncut
  // text was the bubbles that went and then what the cut held back after them.
  it("words that go whole keep their order: every finding, then what could not be confirmed (MY12)", async () => {
    const who = await aPerson();
    const claims = Array.from(
      { length: 14 },
      (_, at) =>
        `Vendor number ${String(at + 1)} was paid on two separate days in the same week, for the same amount each time.`
    );
    const id = await stoodCodeJob(who, {
      label: "Vendor payments",
      claims,
      gap: "Two invoices were images too blurred to read.",
      files: [{ name: "vendor-payments.xlsx", format: "xlsx" }],
      page: true,
    });
    await deliverIfFinished(id);
    const words = counted.arrived[0]?.words ?? "";
    // Row AZ10's wording of the gap line (JM1).
    const gapAt = words.indexOf("I couldn't find out:");
    expect(gapAt).toBeGreaterThan(-1);
    for (const at of [1, 7, 14]) {
      const claimAt = words.indexOf(`Vendor number ${String(at)} was paid`);
      expect(claimAt).toBeGreaterThan(-1);
      expect(claimAt).toBeLessThan(gapAt);
    }
  });

  it("with no file of its own, only its page, what could not be confirmed is still said", async () => {
    const who = await aPerson();
    const id = await stoodCodeJob(who, {
      label: "Loan check",
      claims: ["The monthly payment works out to 1,240 over 20 years."],
      gap: "The bank's fee schedule could not be opened.",
      files: [],
      page: true,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.arrived[0]?.words).toContain(
      // Row AZ10, as above (JM1).
      "I couldn't find out: The bank's fee schedule could not be opened."
    );
  });
});

// JC8: the gate ran in the hour after a day turned somewhere, so the daily notice was due and was
// folded onto the words' last line, the gap line (DN2): matched by value, the line kept the gap.
// Told two days ago here, so the notice is due whatever the hour.
describe("a notice due on a code job's caption (JC8)", () => {
  it("the gap line still goes from the caption, and the notice is still said, once, at its end", async () => {
    const who = await aPerson();
    await database
      .update(channelIdentities)
      .set({ disclosedAt: new Date(Date.now() - 2 * 86_400_000) })
      .where(eq(channelIdentities.userId, who.userId));
    const id = await stoodCodeJob(who, {
      label: "Card statement sheet",
      claims: [
        "Three charges appear twice: two at a grocer and one at a fuel station.",
      ],
      gap: "The original scan was unavailable, so a misread line could not be checked against it.",
      files: [{ name: "card-statement.xlsx", format: "xlsx" }],
      page: true,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    const caption = files[0]?.caption ?? "";
    expect(caption).not.toMatch(/Couldn't confirm|I couldn't find out/u);
    expect(caption).not.toContain("could not be checked against it");
    expect(caption.match(/your AI agent\.\)/gu)).toHaveLength(1);
    expect(caption).toMatch(/a fuel station\. \(I'm \S+, your AI agent\.\)/u);
  });
});
