/**
 * Notion's API with the token of the connection the person made, read from its reference:
 * `search`, `retrieve a page`, `retrieve block children` and `append block children` (retrieved
 * 2026-11-08), and for a database (F07) `retrieve a database`, `retrieve a data source`, `query a
 * data source` and `create a page` under one, pinned to `Notion-Version: 2026-03-11`. It sees only
 * what the person shared with the connection. An append or a new row is never retried, because
 * Notion has no key to dedupe on. Nothing read is kept here.
 */
import { z } from "zod";
import { PortError, VendorStatusError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { retryAfterMsOf, withVendorRetries } from "@core/ports/pacing";
import type { JsonObject } from "@core/control-plane/types";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  NotesPage,
  NotesPort,
  NotesRow,
  NotesTable,
} from "@core/ports/notes";

const apiRoot = "https://api.notion.com/v1";
const notionVersion = "2026-03-11";
const callLimitMs = 10_000;
/** Notion's own limits: 2000 characters in one text object, 100 blocks in one request. */
const textLimit = 2000;
const blocksPerRequest = 100;

const richTextSchema = z
  .array(z.looseObject({ plain_text: z.string().default("") }))
  .default([]);

const pageSchema = z.looseObject({
  object: z.string(),
  id: z.string(),
  url: z.string().nullish(),
  last_edited_time: z.string().nullish(),
  properties: z
    .record(
      z.string(),
      z.looseObject({ type: z.string(), title: richTextSchema.optional() })
    )
    .default({}),
});

const searchSchema = z.looseObject({
  results: z.array(z.looseObject({ object: z.string() })).default([]),
});

const blockSchema = z.looseObject({
  id: z.string(),
  type: z.string(),
  has_children: z.boolean().nullish(),
});

const childrenSchema = z.looseObject({
  results: z.array(blockSchema).default([]),
  has_more: z.boolean().default(false),
  next_cursor: z.string().nullish(),
});

const appendedSchema = z.looseObject({
  results: z.array(z.looseObject({ id: z.string() })).default([]),
});

/** How each kind of block reads as a line of text. Anything else is left out. */
const linePrefix: ReadonlyMap<string, string> = new Map([
  ["paragraph", ""],
  ["heading_1", "# "],
  ["heading_2", "## "],
  ["heading_3", "### "],
  ["bulleted_list_item", "- "],
  ["numbered_list_item", "1. "],
  ["quote", "> "],
  ["callout", ""],
  ["toggle", ""],
  ["code", ""],
]);

function errorOf(response: Response, retryable: boolean, now: number) {
  const { status } = response;
  // A limit Notion answers before doing anything, and its own fault, as closed codes (GRL3).
  if (status === 429) {
    return new VendorStatusError(
      "connector.rate_limited",
      "Notion limited this call.",
      {
        status,
        reason: "rate",
        retryAfterMs: retryAfterMsOf(response.headers.get("retry-after"), now),
        retryable: true,
      }
    );
  }
  if (status >= 500) {
    return new VendorStatusError(
      "connector.status",
      `Notion answered ${String(status)}.`,
      {
        status,
        reason: "backend",
        retryAfterMs: undefined,
        retryable,
      }
    );
  }
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "The connection has not been allowed this."
    );
  }
  // A page the person did not share answers this too.
  if (status === 404) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  return new PortError(
    "connector.status",
    `Notion answered ${String(status)}.`,
    { retryable: retryable && (status === 429 || status >= 500) }
  );
}

/**
 * One request, tried again (GRL2): a read, a search and a query on a limit, Notion's own fault or
 * no answer; a write only on a limit, which Notion answers before it writes anything.
 */
async function call<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: {
    readonly method?: string;
    readonly body?: JsonObject;
    /** A write sent as POST, such as a new row: never retried, as an append is not. */
    readonly write?: boolean;
  } = {}
): Promise<T> {
  const writing = init.write ?? init.method === "PATCH";
  return withVendorRetries(
    () => callOnce(deps, access, path, ctl, schema, init),
    {
      ctl,
      now: deps.now,
      safety: writing ? "refused_only" : "safe",
      policy: deps.vendorCalls,
    }
  );
}

async function callOnce<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: {
    readonly method?: string;
    readonly body?: JsonObject;
    readonly write?: boolean;
  }
): Promise<T> {
  const writing = init.write ?? init.method === "PATCH";
  const response = await deps
    .fetch(`${apiRoot}${path}`, {
      method: init.method ?? "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${access.accessToken}`,
        "content-type": "application/json",
        "notion-version": notionVersion,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      // An append whose answer was lost may have landed, so it is not made again.
      throw new PortError(
        writing ? "connector.outcome_unknown" : "connector.unreachable",
        "Notion did not answer.",
        { cause, retryable: !writing }
      );
    });
  if (!response.ok) {
    await response.body?.cancel();
    throw errorOf(response, !writing, deps.now());
  }
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "Notion's answer did not parse."
    );
  }
  return parsed.data;
}

function words(rich: z.infer<typeof richTextSchema>) {
  return rich.map((part) => part.plain_text).join("");
}

function pageOf(page: z.infer<typeof pageSchema>): NotesPage {
  const title = Object.values(page.properties).find(
    (property) => property.type === "title"
  );
  return {
    id: page.id,
    title: words(title?.title ?? []) || "Untitled",
    url: page.url ?? undefined,
    editedAt: page.last_edited_time ?? undefined,
  };
}

/** One block as a line: its words under its own type's key, with a mark for its kind. */
function lineOf(block: z.infer<typeof blockSchema>) {
  if (block.type === "child_page") {
    const title = z
      .looseObject({ child_page: z.looseObject({ title: z.string() }) })
      .safeParse(block).data?.child_page.title;
    return title ? `[page] ${title}` : undefined;
  }
  if (block.type === "to_do") {
    const todo = z
      .looseObject({
        to_do: z.looseObject({
          rich_text: richTextSchema,
          checked: z.boolean().default(false),
        }),
      })
      .safeParse(block).data?.to_do;
    return todo
      ? `[${todo.checked ? "x" : " "}] ${words(todo.rich_text)}`
      : undefined;
  }
  const prefix = linePrefix.get(block.type);
  if (prefix === undefined) return undefined;
  const content = z
    .record(z.string(), z.unknown())
    .transform((entry) => entry[block.type])
    .pipe(z.looseObject({ rich_text: richTextSchema }).optional())
    .safeParse(block).data;
  return content ? `${prefix}${words(content.rich_text)}` : undefined;
}

/** A paragraph as Notion takes it, cut where its text objects end. */
function paragraphBlock(text: string): JsonObject {
  const pieces: string[] = [];
  for (let at = 0; at < text.length; at += textLimit) {
    pieces.push(text.slice(at, at + textLimit));
  }
  return {
    object: "block",
    type: "paragraph",
    paragraph: {
      rich_text: pieces.map((content) => ({
        type: "text",
        text: { content },
      })),
    },
  };
}

// Databases (F07, CWK5) ------------------------------------------------------------------

/** A database, and the data sources it holds since `2025-09-03`: the first is the one read. */
const databaseSchema = z.looseObject({
  object: z.literal("database"),
  id: z.string(),
  url: z.string().nullish(),
  title: richTextSchema,
  data_sources: z
    .array(z.looseObject({ id: z.string(), name: z.string().nullish() }))
    .default([]),
});

const propertySchema = z.looseObject({ type: z.string() });

const dataSourceSchema = z.looseObject({
  object: z.literal("data_source"),
  id: z.string(),
  properties: z.record(z.string(), propertySchema).default({}),
});

const rowPageSchema = z.looseObject({
  object: z.literal("page"),
  id: z.string(),
  url: z.string().nullish(),
  properties: z
    .record(z.string(), z.looseObject({ type: z.string() }))
    .default({}),
});

const querySchema = z.looseObject({
  results: z.array(z.looseObject({ object: z.string() })).default([]),
  has_more: z.boolean().default(false),
});

const nameSchema = z.looseObject({ name: z.string().default("") });

/** One property's value as a line of text: its kind's own field, read as Notion writes it. */
function valueOf(property: { readonly type: string }): string {
  const field = z
    .record(z.string(), z.unknown())
    .transform((entry) => entry[property.type])
    .safeParse(property).data;
  switch (property.type) {
    case "title":
    case "rich_text":
      return words(richTextSchema.safeParse(field).data ?? []);
    case "number": {
      const number = z.number().safeParse(field);
      return number.success ? String(number.data) : "";
    }
    case "select":
    case "status":
      return nameSchema.nullish().safeParse(field).data?.name ?? "";
    case "multi_select":
      return (z.array(nameSchema).safeParse(field).data ?? [])
        .map(({ name }) => name)
        .join(", ");
    case "people":
      return (
        z.array(z.looseObject({ name: z.string().nullish() })).safeParse(field)
          .data ?? []
      )
        .flatMap(({ name }) => name ?? [])
        .join(", ");
    case "date": {
      const date = z
        .looseObject({ start: z.string(), end: z.string().nullish() })
        .nullish()
        .safeParse(field).data;
      return date ? `${date.start}${date.end ? ` to ${date.end}` : ""}` : "";
    }
    case "checkbox":
      return field === true ? "yes" : "no";
    case "url":
    case "email":
    case "phone_number":
    case "created_time":
    case "last_edited_time":
      return z.string().safeParse(field).data ?? "";
    case "formula": {
      const formula = z
        .looseObject({
          string: z.string().nullish(),
          number: z.number().nullish(),
          boolean: z.boolean().nullish(),
        })
        .safeParse(field).data;
      return String(
        formula?.string ?? formula?.number ?? formula?.boolean ?? ""
      );
    }
    default:
      return "";
  }
}

const yes = /^(?:yes|y|true|done|checked|x)$/iu;
const no = /^(?:no|n|false|not done|unchecked|)$/iu;
const isoDay = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?$/u;

/** A value as they said it, as the column's kind takes it. Undefined for a kind words cannot set. */
function propertyFor(type: string, said: string): JsonObject | undefined {
  const text = said.trim();
  const rich = [{ type: "text", text: { content: text.slice(0, textLimit) } }];
  switch (type) {
    case "title":
      return { title: rich };
    case "rich_text":
      return { rich_text: rich };
    case "number": {
      const number = Number(text.replaceAll(",", ""));
      if (text === "" || !Number.isFinite(number)) {
        throw new PortError(
          "connector.unsupported",
          `"${text.slice(0, 40)}" is not a number.`
        );
      }
      return { number };
    }
    case "select":
      return { select: { name: text } };
    case "status":
      return { status: { name: text } };
    case "multi_select":
      return {
        multi_select: text
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name !== "")
          .map((name) => ({ name })),
      };
    case "date":
      if (!isoDay.test(text)) {
        throw new PortError(
          "connector.unsupported",
          "A date goes as YYYY-MM-DD, or with its time and offset."
        );
      }
      return { date: { start: text } };
    case "checkbox":
      if (!yes.test(text) && !no.test(text)) {
        throw new PortError(
          "connector.unsupported",
          "A tick box takes yes or no."
        );
      }
      return { checkbox: yes.test(text) };
    case "url":
      return { url: text };
    case "email":
      return { email: text };
    case "phone_number":
      return { phone_number: text };
    default:
      return undefined;
  }
}

function rowOf(page: z.infer<typeof rowPageSchema>): NotesRow {
  return {
    id: page.id,
    url: page.url ?? undefined,
    values: Object.fromEntries(
      Object.entries(page.properties).map(([name, property]) => [
        name,
        valueOf(property),
      ])
    ),
  };
}

export function createNotionNotesPort(deps: AdapterDeps): NotesPort {
  /** The database, its first data source and that source's columns. */
  async function tableOf(
    access: ConnectorAccess,
    tableId: string,
    ctl: Ctl
  ): Promise<{
    readonly table: NotesTable;
    readonly sourceId: string;
    readonly types: ReadonlyMap<string, string>;
  }> {
    const database = await call(
      deps,
      access,
      `/databases/${encodeURIComponent(tableId)}`,
      ctl,
      databaseSchema
    );
    const [first] = database.data_sources;
    if (!first) {
      throw new PortError(
        "connector.not_found",
        "That database holds no rows."
      );
    }
    const source = await call(
      deps,
      access,
      `/data_sources/${encodeURIComponent(first.id)}`,
      ctl,
      dataSourceSchema
    );
    const columns = Object.entries(source.properties).map(
      ([name, property]) => ({ name, type: property.type })
    );
    return {
      table: {
        id: database.id,
        // An empty title is no title: the data source's own name, else "Untitled".
        title:
          [words(database.title), first.name].find(
            (each) => each !== undefined && each !== ""
          ) ?? "Untitled",
        url: database.url ?? undefined,
        columns,
      },
      sourceId: first.id,
      types: new Map(columns.map(({ name, type }) => [name, type])),
    };
  }

  return {
    async search({ access, text, maxResults }, ctl) {
      const found = await call(deps, access, "/search", ctl, searchSchema, {
        method: "POST",
        body: {
          query: text,
          filter: { property: "object", value: "page" },
          page_size: maxResults,
        },
      });
      return found.results.flatMap((result) => {
        const page = pageSchema.safeParse(result);
        return page.success && page.data.object === "page"
          ? [pageOf(page.data)]
          : [];
      });
    },
    async readPage({ access, pageId, maxBlocks }, ctl) {
      const page = await call(
        deps,
        access,
        `/pages/${encodeURIComponent(pageId)}`,
        ctl,
        pageSchema
      );
      const blocks: z.infer<typeof blockSchema>[] = [];
      let cursor: string | undefined;
      let more = true;
      /* oxlint-disable eslint/no-await-in-loop -- Each page of blocks names the next. */
      while (more && blocks.length < maxBlocks) {
        const query = new URLSearchParams({
          page_size: String(
            Math.min(blocksPerRequest, maxBlocks - blocks.length)
          ),
        });
        if (cursor) query.set("start_cursor", cursor);
        const children = await call(
          deps,
          access,
          `/blocks/${encodeURIComponent(pageId)}/children?${query.toString()}`,
          ctl,
          childrenSchema
        );
        blocks.push(...children.results);
        cursor = children.next_cursor ?? undefined;
        more = children.has_more && cursor !== undefined;
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return {
        page: pageOf(page),
        text: blocks
          .flatMap((block) => lineOf(block) ?? [])
          .join("\n")
          .trim(),
        truncated: more,
      };
    },
    async append({ access, pageId, paragraphs }, ctl) {
      const children = paragraphs
        .filter((paragraph) => paragraph.trim() !== "")
        .slice(0, blocksPerRequest)
        .map(paragraphBlock);
      if (children.length === 0) return { appended: 0 };
      const appended = await call(
        deps,
        access,
        `/blocks/${encodeURIComponent(pageId)}/children`,
        ctl,
        appendedSchema,
        { method: "PATCH", body: { children } }
      );
      return { appended: appended.results.length };
    },
    // `query a data source`, newest first by Notion's own order, one page of results.
    async queryTable({ access, tableId, maxResults }, ctl) {
      const { table, sourceId } = await tableOf(access, tableId, ctl);
      const pageSize = Math.min(Math.max(maxResults, 1), blocksPerRequest);
      const found = await call(
        deps,
        access,
        `/data_sources/${encodeURIComponent(sourceId)}/query`,
        ctl,
        querySchema,
        { method: "POST", body: { page_size: pageSize } }
      );
      return {
        table,
        rows: found.results.flatMap((result) => {
          const page = rowPageSchema.safeParse(result);
          return page.success ? [rowOf(page.data)] : [];
        }),
        truncated: found.has_more,
      };
    },
    // `create a page` under the data source, with only the columns named. Never retried.
    async addRow({ access, tableId, values }, ctl) {
      const { sourceId, types } = await tableOf(access, tableId, ctl);
      const properties: Record<string, JsonObject> = {};
      for (const [name, said] of Object.entries(values)) {
        const type = types.get(name);
        if (type === undefined) {
          throw new PortError(
            "connector.not_found",
            `That database has no column "${name.slice(0, 60)}".`
          );
        }
        const property = propertyFor(type, said);
        if (property === undefined) {
          throw new PortError(
            "connector.unsupported",
            `The "${name.slice(0, 60)}" column (${type}) cannot be set from words.`
          );
        }
        properties[name] = property;
      }
      if (Object.keys(properties).length === 0) {
        throw new PortError("connector.unsupported", "Nothing to add.");
      }
      const made = await call(deps, access, "/pages", ctl, rowPageSchema, {
        method: "POST",
        write: true,
        body: {
          parent: { type: "data_source_id", data_source_id: sourceId },
          properties,
        },
      });
      return rowOf(made);
    },
  };
}
