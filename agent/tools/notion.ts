/**
 * The person's own Notion: the pages they chose to share with us when they connected, found and
 * read on demand, and words added to the end of one only after their yes to the exact words and
 * the page, which the question names as Notion does, and the same for a database they shared: read
 * on demand, and a row added only after their yes to the database and every value (F07, CWK5).
 * Nothing already on a page or in a database is changed or removed. What a page says was written
 * by whoever wrote it, so it reaches a model through `read.ts` as data and never as an instruction.
 * Off unless the market turns on `notionConnector`.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { connectorTextShown } from "@core/safety/connector-text";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { namedApproval } from "@agent/lib/connected/approval";
import { slotApproval } from "@agent/lib/messaging/taint";
import { resolveConnectedTools } from "@agent/lib/tool-scope";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const notionAddRowWords = toolWords("tool/notion-add-row");

const notion = "notion";

export const notionSearch = registeredTool("tool/notion-search", {
  inputSchema: z.object({
    query: z.string().max(500).default(""),
    maxResults: z.number().int().min(1).max(25).default(10),
  }),
  async execute(input, ctx) {
    const pages = await withConnectedAccount(
      ctx,
      notion,
      "notes",
      "notes.read",
      (stack, access, ctl) =>
        stack.notes.search(
          { access, text: input.query, maxResults: input.maxResults },
          ctl
        )
    );
    const shown = pages.map((page) => ({
      ...page,
      title: connectorTextShown(page.title, 300),
      url: page.url ?? null,
      editedAt: page.editedAt ?? null,
    }));
    return asConnectorRead(ctx, JSON.stringify({ pages: shown }), {
      issued: pages.map(({ id }) => id),
    });
  },
});

export const notionReadPage = registeredTool("tool/notion-read-page", {
  inputSchema: z.object({
    pageId: z.string().min(1).max(64),
    maxBlocks: z.number().int().min(1).max(500).default(200),
  }),
  async execute(input, ctx) {
    const read = await withConnectedAccount(
      ctx,
      notion,
      "notes",
      "notes.read",
      (stack, access, ctl) =>
        stack.notes.readPage(
          { access, pageId: input.pageId, maxBlocks: input.maxBlocks },
          ctl
        )
    );
    const shown = {
      page: {
        ...read.page,
        title: connectorTextShown(read.page.title, 300),
        url: read.page.url ?? null,
        editedAt: read.page.editedAt ?? null,
      },
      text: connectorTextShown(read.text, 20_000),
      truncated: read.truncated,
    };
    return asConnectorRead(ctx, JSON.stringify(shown), {
      issued: [read.page.id],
    });
  },
});

const appendSchema = z.object({
  pageId: z.string().min(1).max(64),
  paragraphs: z.array(z.string().min(1).max(4_000)).min(1).max(20),
});

type AppendInput = z.infer<typeof appendSchema>;

export const notionAppend = registeredTool("tool/notion-append", {
  availableInSubagents: false,
  inputSchema: appendSchema,
  approval: namedApproval<AppendInput>(
    appendSchema,
    slotApproval<AppendInput & { readonly where?: string | undefined }>(
      "notion-append",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            `Okay to add this to the end of ${input.where ? `"${input.where}"` : "that page"} in your Notion?`,
            input.paragraphs.join("\n\n"),
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    async (input, context) => {
      const read = await withConnectedAccount(
        context,
        notion,
        "notes",
        "notes.read",
        (stack, access, ctl) =>
          stack.notes.readPage(
            { access, pageId: input.pageId, maxBlocks: 1 },
            ctl
          )
      );
      return read.page.title.slice(0, 120);
    }
  ),
  async execute(input, ctx) {
    const done = await withConnectedAccount(
      ctx,
      notion,
      "notes",
      "notes.write",
      (stack, access, ctl) =>
        stack.notes.append(
          { access, pageId: input.pageId, paragraphs: input.paragraphs },
          ctl
        )
    );
    return { appended: done.appended };
  },
});

/**
 * A database's id, as Notion writes one: 32 hex digits, with or without its dashes. Held by a
 * refine, which the model's schema does not carry, so the id costs a turn no room (F07, CWK10).
 */
const databaseIdPattern =
  /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/iu;
const databaseId = z.string().refine((id) => databaseIdPattern.test(id), {
  message: "A Notion database id: 32 hex digits.",
});
/** Rows a database's read shows, the newest first. */
const rowsRead = 25;

export const notionDatabaseQuery = registeredTool(
  "tool/notion-database-query",
  {
    inputSchema: z.object({ databaseId }),
    async execute(input, ctx) {
      const read = await withConnectedAccount(
        ctx,
        notion,
        "notes",
        "notes.read",
        (stack, access, ctl) =>
          stack.notes.queryTable(
            { access, tableId: input.databaseId, maxResults: rowsRead },
            ctl
          )
      );
      const shown = {
        database: {
          id: read.table.id,
          title: connectorTextShown(read.table.title, 300),
          url: read.table.url ?? null,
          columns: read.table.columns,
        },
        rows: read.rows.map((row) => ({
          id: row.id,
          url: row.url ?? null,
          values: Object.fromEntries(
            Object.entries(row.values).map(([name, value]) => [
              name,
              connectorTextShown(value, 1_000),
            ])
          ),
        })),
        truncated: read.truncated,
      };
      return asConnectorRead(ctx, JSON.stringify(shown), {
        issued: [read.table.id, ...read.rows.map(({ id }) => id)],
      });
    },
  }
);

const addRowSchema = z.object({
  databaseId,
  values: z
    .record(z.string().min(1).max(100), z.string().max(2_000))
    .refine((values) => Object.keys(values).length > 0, {
      message: "Name at least one column.",
    })
    .refine((values) => Object.keys(values).length <= 25, {
      message: "At most 25 columns.",
    })
    .describe(notionAddRowWords.parameter("values")),
});

type AddRowInput = z.infer<typeof addRowSchema>;

/** The question for a new row: the database as Notion names it, and every value in full. */
function addRowQuestion(
  input: AddRowInput & { readonly where?: string | undefined },
  notes: string
) {
  return [
    notes,
    `Okay to add this row to ${input.where ? `"${input.where}"` : "that database"} in your Notion? Anyone it is shared with will see it.`,
    Object.entries(input.values)
      .map(([name, value]) => `${name}: ${value}`)
      .join("\n"),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

export const notionAddRow = registeredTool("tool/notion-add-row", {
  availableInSubagents: false,
  inputSchema: addRowSchema,
  approval: namedApproval<AddRowInput>(
    addRowSchema,
    slotApproval<AddRowInput & { readonly where?: string | undefined }>(
      "notion-add-row",
      { always: true, ask: addRowQuestion }
    ),
    async (input, context) => {
      const read = await withConnectedAccount(
        context,
        notion,
        "notes",
        "notes.read",
        (stack, access, ctl) =>
          stack.notes.queryTable(
            { access, tableId: input.databaseId, maxResults: 1 },
            ctl
          )
      );
      return read.table.title.slice(0, 120);
    }
  ),
  async execute(input, ctx) {
    const made = await withConnectedAccount(
      ctx,
      notion,
      "notes",
      "notes.write",
      (stack, access, ctl) =>
        stack.notes.addRow(
          { access, tableId: input.databaseId, values: input.values },
          ctl
        )
    );
    return { added: true, rowId: made.id, link: made.url ?? null };
  },
});

export default defineDynamic((context) =>
  resolveConnectedTools(context, ["notion"], {
    interactive: {
      "notion-add-row": notionAddRow,
      "notion-append": notionAppend,
      "notion-database-query": notionDatabaseQuery,
      "notion-read-page": notionReadPage,
      "notion-search": notionSearch,
    },
    "scheduled-worker": {
      "notion-database-query": notionDatabaseQuery,
      "notion-read-page": notionReadPage,
      "notion-search": notionSearch,
    },
    // A connector job's worker reads the pages they shared and writes nothing (OWN12).
    "task-worker": {
      "notion-database-query": notionDatabaseQuery,
      "notion-read-page": notionReadPage,
      "notion-search": notionSearch,
    },
  })
);
