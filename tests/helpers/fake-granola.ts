/**
 * Granola's public API v1 in its own wire format, in memory, so the real adapters parse real
 * bytes (wave 9, 9E): `GET /v1/notes` with `created_after`, `page_size` (1 to 30) and a `cursor`,
 * answering `notes`, `hasMore` and `cursor`; and `GET /v1/notes/{id}` with its attendees, calendar
 * event and summaries. A key is a bearer token. Nothing here reaches Granola. Shapes from Granola's
 * API reference (retrieved 2026-11-11).
 */

export interface FakeGranolaNote {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly attendees?: readonly {
    readonly name: string | null;
    readonly email: string;
  }[];
  readonly startAt?: string;
  readonly summaryMarkdown?: string;
  readonly deleted?: boolean;
}

export class FakeGranola {
  readonly hits: string[] = [];
  readonly #key: string;
  readonly #owner: { readonly name: string; readonly email: string };
  readonly notes: FakeGranolaNote[];

  constructor(
    key: string,
    seed: {
      readonly owner?: { readonly name: string; readonly email: string };
      readonly notes?: readonly FakeGranolaNote[];
    } = {}
  ) {
    this.#key = key;
    this.#owner = seed.owner ?? {
      name: "Ana Gomez",
      email: "ana@seedfund.example",
    };
    this.notes = [...(seed.notes ?? [])];
  }

  #summary(note: FakeGranolaNote) {
    return {
      id: note.id,
      object: "note",
      title: note.title,
      owner: this.#owner,
      created_at: note.createdAt,
      updated_at: note.createdAt,
      deleted_at: note.deleted === true ? note.createdAt : null,
    };
  }

  handle(request: Request): Response {
    const url = new URL(request.url);
    this.hits.push(`${request.method} ${url.pathname}${url.search}`);
    if (request.headers.get("authorization") !== `Bearer ${this.#key}`) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    if (url.pathname === "/v1/notes" && request.method === "GET") {
      const after = url.searchParams.get("created_after");
      const size = Number(url.searchParams.get("page_size") ?? "10");
      if (!Number.isInteger(size) || size < 1 || size > 30) {
        return Response.json(
          { message: "page_size must be 1 to 30" },
          { status: 400 }
        );
      }
      const from = Number(url.searchParams.get("cursor") ?? "0");
      const matching = this.notes
        .filter((note) => after === null || note.createdAt > after)
        .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
      const page = matching.slice(from, from + size);
      const more = from + size < matching.length;
      return Response.json({
        notes: page.map((note) => this.#summary(note)),
        hasMore: more,
        cursor: more ? String(from + size) : null,
      });
    }
    const one = /^\/v1\/notes\/([^/]+)$/u.exec(url.pathname);
    if (one && request.method === "GET") {
      const note = this.notes.find((candidate) => candidate.id === one[1]);
      if (note === undefined) {
        return Response.json({ message: "Not found" }, { status: 404 });
      }
      return Response.json({
        ...this.#summary(note),
        web_url: `https://notes.granola.ai/d/${note.id}`,
        calendar_event:
          note.startAt === undefined
            ? null
            : {
                event_title: note.title,
                invitees: (note.attendees ?? []).map(({ email }) => ({
                  email,
                })),
                organiser: this.#owner.email,
                calendar_event_id: null,
                scheduled_start_time: note.startAt,
                scheduled_end_time: null,
              },
        attachments: [],
        attendees: note.attendees ?? [],
        folder_membership: [],
        space_membership: [],
        summary_text: (note.summaryMarkdown ?? "").replaceAll(/[#*]/gu, ""),
        summary_markdown: note.summaryMarkdown ?? null,
        transcript:
          url.searchParams.get("include") === "transcript" ? [] : null,
      });
    }
    return Response.json({ message: "Not found" }, { status: 404 });
  }
}
