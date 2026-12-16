/**
 * One Notion database in Notion's own wire format (`Notion-Version: 2026-03-11`, where a database
 * holds data sources), in memory, so the real adapter parses real bytes (F07): `GET
 * /v1/databases/{id}`, `GET /v1/data_sources/{id}`, `POST /v1/data_sources/{id}/query` and `POST
 * /v1/pages` under that data source. A database the connection was not shared answers 404, as
 * Notion does, and a connection planted as read-only gets 403 on a new row. Each row's properties
 * are written as Notion writes them, so what a row says is read through the adapter's own reads.
 * Nothing here reaches Notion.
 */
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";

export interface FakeNotionColumn {
  readonly name: string;
  readonly type: string;
}

const createSchema = z.looseObject({
  parent: z.looseObject({
    type: z.literal("data_source_id"),
    data_source_id: z.string(),
  }),
  properties: z.record(z.string(), z.record(z.string(), jsonValueSchema)),
});

/** Notion's answer for a database that is not there or not shared with the integration. */
function notFound() {
  return Response.json(
    {
      object: "error",
      status: 404,
      code: "object_not_found",
      message: "Could not find database. Make sure it is shared.",
    },
    { status: 404 }
  );
}

export class FakeNotionDatabase {
  readonly writes: { readonly body: string }[] = [];
  readonly databaseId: string;
  readonly sourceId: string;
  readonly #title: string;
  readonly #columns: readonly FakeNotionColumn[];
  readonly #rows: {
    id: string;
    properties: Partial<Record<string, JsonValue>>;
  }[];
  readonly #readOnly: boolean;
  #next = 0;

  constructor(seed: {
    readonly databaseId: string;
    readonly title: string;
    readonly columns: readonly FakeNotionColumn[];
    /** Each row's properties as Notion writes them, by column name. */
    readonly rows?: readonly Partial<Record<string, JsonValue>>[];
    readonly readOnly?: boolean;
  }) {
    this.databaseId = seed.databaseId;
    this.sourceId = `${seed.databaseId}-source`;
    this.#title = seed.title;
    this.#columns = seed.columns;
    this.#readOnly = seed.readOnly ?? false;
    this.#rows = (seed.rows ?? []).map((properties, index) => ({
      id: `row-${String(index + 1)}`,
      properties: { ...properties },
    }));
  }

  /** A page as Notion returns it: each property with its id and type beside its value. */
  #page(row: { id: string; properties: Partial<Record<string, JsonValue>> }) {
    return {
      object: "page",
      id: row.id,
      url: `https://www.notion.so/${row.id}`,
      parent: { type: "data_source_id", data_source_id: this.sourceId },
      properties: Object.fromEntries(
        this.#columns.map(({ name, type }) => [
          name,
          { id: name.slice(0, 4), type, [type]: row.properties[name] ?? null },
        ])
      ),
    };
  }

  /** The answer for a request this database owns, or undefined for one it does not. */
  async handle(request: {
    readonly url: string;
    readonly method: string;
    readonly body: string;
  }): Promise<Response | undefined> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/v1/databases/")) {
      if (pathname !== `/v1/databases/${this.databaseId}`) return notFound();
      return Response.json({
        object: "database",
        id: this.databaseId,
        url: `https://www.notion.so/${this.databaseId}`,
        title: [{ type: "text", plain_text: this.#title }],
        data_sources: [{ id: this.sourceId, name: this.#title }],
      });
    }
    if (pathname === `/v1/data_sources/${this.sourceId}`) {
      return Response.json({
        object: "data_source",
        id: this.sourceId,
        properties: Object.fromEntries(
          this.#columns.map(({ name, type }) => [
            name,
            { id: name.slice(0, 4), name, type, [type]: {} },
          ])
        ),
      });
    }
    if (
      pathname === `/v1/data_sources/${this.sourceId}/query` &&
      request.method === "POST"
    ) {
      const size = z
        .looseObject({ page_size: z.number().int().default(100) })
        .parse(JSON.parse(request.body || "{}")).page_size;
      const newest = this.#rows.toReversed();
      return Response.json({
        object: "list",
        results: newest.slice(0, size).map((row) => this.#page(row)),
        has_more: newest.length > size,
        next_cursor: newest.length > size ? "cursor-2" : null,
      });
    }
    if (pathname === "/v1/pages" && request.method === "POST") {
      const made = createSchema.safeParse(JSON.parse(request.body));
      if (!made.success || made.data.parent.data_source_id !== this.sourceId) {
        return undefined;
      }
      if (this.#readOnly) {
        return Response.json(
          {
            object: "error",
            status: 403,
            code: "restricted_resource",
            message: "Insufficient permissions for this endpoint.",
          },
          { status: 403 }
        );
      }
      const known = new Map(
        this.#columns.map(({ name, type }) => [name, type])
      );
      const properties: Partial<Record<string, JsonValue>> = {};
      for (const [name, value] of Object.entries(made.data.properties)) {
        const type = known.get(name);
        if (type === undefined || !(type in value)) {
          return Response.json(
            {
              object: "error",
              status: 400,
              code: "validation_error",
              message: `${name} is not a property that exists.`,
            },
            { status: 400 }
          );
        }
        // Notion answers rich text with its plain text beside what was sent.
        properties[name] =
          type === "title" || type === "rich_text"
            ? z
                .array(
                  z.looseObject({
                    text: z.looseObject({ content: z.string() }),
                  })
                )
                .parse(value[type])
                .map((part) => ({
                  type: "text",
                  text: { content: part.text.content },
                  plain_text: part.text.content,
                }))
            : value[type];
      }
      this.writes.push({ body: request.body });
      this.#next += 1;
      const row = { id: `new-row-${String(this.#next)}`, properties };
      this.#rows.push(row);
      return Response.json(this.#page(row));
    }
    return undefined;
  }
}
