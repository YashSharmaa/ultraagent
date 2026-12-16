/**
 * A made sheet's formulas through the real `make_document` on a worker's turn, drawn and read back
 * by the real local documents adapter (OM-2). A column formula that reads one fixed data row is
 * refused by the schema the model is given, with `{r}` in the reason; one that slips past with its
 * row anchored and comes out the same on every row while the figures it reads differ is not kept;
 * the same sheet written with each row's own cells is; and one wide row gets a layout note, never
 * a refusal. Made-up sheets, in another script and another order than the replay that found it.
 */
import type * as EveTools from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as Buyer from "@agent/lib/commerce/buyer";
import type * as Files from "@agent/lib/documents/files";
import type * as Worker from "@agent/lib/orchestration/worker";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import type { DocumentSpecInput } from "@core/ports/document";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";

const kept = vi.hoisted(() => ({ files: 0 }));

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(fn: T) => fn,
}));
vi.mock("@agent/lib/commerce/buyer", async (importOriginal) => ({
  ...(await importOriginal<typeof Buyer>()),
  featureOn: (_market: string, feature: string) => feature === "officeExtras",
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
    },
  };
});
vi.mock("@db/services/tasks", () => ({
  readTask: async () => ({
    conversationId: "conversation-sheet",
    userId: "user-sheet",
    market: "us",
  }),
}));
vi.mock("@agent/lib/teams/kits", () => ({
  brandLookFor: async () => undefined,
}));
vi.mock("@agent/lib/documents/files", async (importOriginal) => ({
  ...(await importOriginal<typeof Files>()),
  keepMadeFile: async () => {
    kept.files += 1;
    return { row: { id: "made-1" } };
  },
}));
vi.mock("@agent/lib/orchestration/worker", async (importOriginal) => ({
  ...(await importOriginal<typeof Worker>()),
  recordEvidence: async () => "evidence-sheet",
}));
vi.mock("@agent/lib/turn-stack", () => {
  const port = createLocalDocumentsPort();
  return {
    turnStack: async () => ({
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      stack: { document: port },
    }),
  };
});

const { default: documents } = await import("@agent/tools/documents");

/** A worker granted `make_document`, as the design tests resolve it. */
const worker = {
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-sheet",
    principalType: "user",
    attributes: {
      taskId: "00000000-0000-4000-8000-0000000000f1",
      rootId: "00000000-0000-4000-8000-0000000000f1",
      attempt: "1",
      market: "us",
      channel: "telegram",
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      grantedTools: "make_document,finish_task",
      kind: "research",
    },
  },
  initiator: null,
};

async function makeDocument() {
  const context = dynamicContextFor({ auth: worker });
  const tool = dynamicTool(
    await evaluateDynamic(documents, context),
    "make_document"
  );
  const schema: unknown = tool.inputSchema;
  if (!(schema instanceof z.ZodType)) throw new Error("not a zod schema");
  const run = async (input: DocumentSpecInput) =>
    z
      .looseObject({
        made: z.boolean(),
        note: z.string().optional(),
        layout: z.string().optional(),
      })
      .parse(
        await tool.execute(
          schema.parse(input),
          // SAFETY: the tool reads the session's auth and the messages the model was given.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
          { ...context, messages: [] } as never
        )
      );
  return { schema, run };
}

/** Bonus by tiers, in Hindi, the score in the second column: Asha's row is not in it. */
const bonus = (formula: string): DocumentSpecInput => ({
  format: "xlsx",
  title: "बोनस",
  sheets: [
    {
      name: "बोनस",
      columns: [
        { header: "कर्मचारी" },
        { header: "बिक्री", kind: "money" },
        { header: "बोनस", kind: "money", formula },
      ],
      rows: [
        ["रीना", 180_000, null],
        ["कबीर", 420_000, null],
        ["तनवीर", 950_000, null],
      ],
      totals: [1, 2],
    },
  ],
});

beforeEach(() => {
  kept.files = 0;
});

describe("a made sheet's formulas are right by construction (OM-2)", () => {
  it("refuses a column formula that reads one fixed data row, saying to use {r}", async () => {
    const { schema } = await makeDocument();
    const parsed = schema.safeParse(
      bonus("=MIN(B2,300000)*3%+MAX(B2-300000,0)*6%")
    );
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain("B{r}");
  });

  it("keeps none of a sheet whose formula column is one figure on every row while sales differ", async () => {
    const { run } = await makeDocument();
    const answer = await run(
      bonus("=IF(B{r}>0,MIN($B$2,300000)*3%+MAX($B$2-300000,0)*6%,0)")
    );
    expect(answer.made).toBe(false);
    expect(answer.note).toContain("{r}");
    expect(answer.note).toContain("बोनस");
    expect(kept.files).toBe(0);
  });

  it("keeps the same sheet written with each row's own cells, with no layout note", async () => {
    const { run } = await makeDocument();
    const answer = await run(
      bonus("=MIN(B{r},300000)*3%+MAX(B{r}-300000,0)*6%")
    );
    expect(answer.made).toBe(true);
    expect(answer.layout).toBeUndefined();
    expect(kept.files).toBe(1);
  });

  it("notes one wide row of items, and still keeps the file", async () => {
    const { run } = await makeDocument();
    const names = ["Lena", "Mateo", "Aiko", "Bongani", "Yusuf", "Ola"];
    const answer = await run({
      format: "xlsx",
      title: "Q4 targets",
      sheets: [
        {
          name: "Targets",
          columns: names.map((name) => ({
            header: `${name} target`,
            kind: "money",
          })),
          rows: [[90_000, 120_000, 75_000, 60_000, 130_000, 88_000]],
        },
      ],
    });
    expect(answer.made).toBe(true);
    expect(answer.layout).toContain("one row per item");
    expect(kept.files).toBe(1);
  });
});
