/**
 * A ledger's live totals are an office extra (W25, decisions SV4 and SX23). Through the real
 * `make_document` on a worker's turn, made from a made-up card export in the conversation: where
 * `officeExtras` is on, the summary carries code's own formulas; where it is off, the same file
 * goes with typed values and no formula anywhere. And a model's own `cellFormulas` never reaches
 * a sheet: the schema the model is given refuses the field. Cold verifier v1 found both stayed
 * green with their code taken out.
 */
import type * as EveTools from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as Buyer from "@agent/lib/commerce/buyer";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type { DocumentSpec } from "@core/ports/document";
import { documentFrameClose, documentFrameOpen } from "@core/media/notes";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";

interface Seen {
  extras: boolean;
  readonly specs: DocumentSpec[];
}
const seen = vi.hoisted((): Seen => ({ extras: true, specs: [] }));

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(fn: T) => fn,
}));
vi.mock("@agent/lib/commerce/buyer", async (importOriginal) => ({
  ...(await importOriginal<typeof Buyer>()),
  featureOn: (_market: string, feature: string) =>
    feature === "officeExtras" ? seen.extras : false,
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
    conversationId: "conversation-ledger",
    userId: "user-ledger",
    market: "us",
  }),
}));
vi.mock("@agent/lib/teams/kits", () => ({
  brandLookFor: async () => undefined,
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => ({
    ctl: () => ({ market: "us", signal: new AbortController().signal }),
    stack: {
      document: {
        // What would be drawn is all this needs; the file stops there.
        render: async (input: { readonly spec: DocumentSpec }) => {
          seen.specs.push(input.spec);
          throw new Error("Not drawn in this test.");
        },
      },
    },
  }),
}));

const { default: documents } = await import("@agent/tools/documents");

/** A worker granted `make_document`, as the design tests resolve it. */
const worker = {
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-ledger",
    principalType: "user",
    attributes: {
      taskId: "00000000-0000-4000-8000-0000000000e1",
      rootId: "00000000-0000-4000-8000-0000000000e1",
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

/** A made-up card export: three months of a subscription and two other payees. */
const csv = [
  "Date,Description,Amount",
  "2026-08-03,FIGMA MONTHLY,-15.00",
  "2026-08-10,CLOUDHOST INC,-120.00",
  "2026-08-20,CLIENT PAYMENT,900.00",
  "2026-09-03,FIGMA MONTHLY,-15.00",
  "2026-09-10,CLOUDHOST INC,-118.00",
  "2026-09-20,CLIENT PAYMENT,900.00",
  "2026-10-03,FIGMA MONTHLY,-15.00",
  "2026-10-10,CLOUDHOST INC,-121.00",
  "2026-10-20,CLIENT PAYMENT,900.00",
].join("\n");

const messages = [
  {
    role: "user",
    content: `They attached a file called "card.csv".\n${documentFrameOpen}\n${csv}\n${documentFrameClose}`,
  },
];

/** The coordinator's own turn, which holds the plain tool where office extras are off (MFI3). */
const coordinator = {
  current: messagingAuth({
    userId: "user-ledger",
    channel: "simulator",
    conversationId: "conversation-ledger",
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "us",
    route: "tools",
    turnKey: "turn-ledger",
    inboundId: 1n,
    subjectHash: "abcdefabcdefabcd",
  }),
  initiator: null,
};

async function makeDocument(auth: typeof worker | typeof coordinator = worker) {
  const context = dynamicContextFor({ auth });
  const resolved = await evaluateDynamic(documents, context);
  const tool = dynamicTool(resolved, "make_document");
  const schema: unknown = tool.inputSchema;
  if (!(schema instanceof z.ZodType)) throw new Error("not a zod schema");
  return { tool, schema, context };
}

const formulasIn = (spec: DocumentSpec | undefined) =>
  JSON.stringify(
    spec !== undefined && "sheets" in spec ? spec.sheets : []
  ).match(/"=|formula/gu)?.length ?? 0;

beforeEach(() => {
  seen.specs.length = 0;
});

describe("a ledger's totals, an office extra (W25)", () => {
  const input = {
    format: "xlsx",
    title: "Card spend",
    from_their_file: {
      categories: [
        { match: "FIGMA", category: "Software" },
        { match: "CLOUDHOST", category: "Cloud" },
        { match: "CLIENT", category: "Income" },
      ],
    },
  };

  it("carries code's formulas where officeExtras is on", async () => {
    seen.extras = true;
    const { tool, schema, context } = await makeDocument();
    await tool.execute(
      schema.parse(input),
      // SAFETY: the tool reads the session's auth and the messages the model was given.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
      { ...context, messages } as never
    );
    expect(formulasIn(seen.specs.at(-1))).toBeGreaterThan(0);
  });

  it("goes with typed values and no formula where it is off", async () => {
    seen.extras = false;
    const { tool, schema, context } = await makeDocument();
    await tool.execute(
      schema.parse(input),
      // SAFETY: as above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
      { ...context, messages } as never
    );
    expect(seen.specs).toHaveLength(1);
    expect(formulasIn(seen.specs[0])).toBe(0);
  });
});

describe("a model's own cell formulas", () => {
  it.each([
    ["a worker", true],
    ["a worker", false],
    ["the coordinator", true],
    ["the coordinator", false],
  ] as const)(
    "are refused by the sheet schema %s is given (office extras %s)",
    async (who, extras) => {
      seen.extras = extras;
      const { schema } = await makeDocument(
        who === "a worker" ? worker : coordinator
      );
      const sheet = {
        name: "Summary",
        columns: [{ header: "A" }],
        rows: [[1]],
      };
      const parse = (extra: { readonly cellFormulas?: unknown }) =>
        schema.safeParse({
          format: "xlsx",
          title: "Sheet",
          sheets: [{ ...sheet, ...extra }],
        });
      expect(parse({}).success).toBe(true);
      const own = parse({
        cellFormulas: [{ row: 1, column: 0, formula: "=SUM(A1:A1)" }],
      });
      expect(own.success).toBe(false);
      expect(own.error?.issues).toEqual([
        expect.objectContaining({
          code: "unrecognized_keys",
          keys: ["cellFormulas"],
        }),
      ]);
    }
  );
});
