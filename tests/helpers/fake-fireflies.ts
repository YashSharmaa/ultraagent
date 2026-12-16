import { z } from "zod";

/**
 * Fireflies' GraphQL API in its own wire format, in memory, so the real adapter parses real bytes
 * (field round 2, B10, decision CDT2): `POST /graphql` with a bearer key, answering the
 * `transcripts` list (`fromDate`, `limit` up to 50, `skip`) and one `transcript(id:)`, each with
 * only the fields the query asked for, and Fireflies' error shape (`errors[].extensions.code`)
 * for a refused key, a missing transcript and the per-minute limit. The transcript below is
 * recorded from the shapes in Fireflies' API reference (retrieved 2026-11-15), with every name,
 * address and line invented. Nothing here reaches Fireflies.
 */

export interface FakeFirefliesTranscript {
  readonly id: string;
  readonly title: string;
  /** Epoch milliseconds, as Fireflies sends `date`. */
  readonly date: number;
  readonly transcript_url: string;
  readonly participants: readonly string[];
  readonly meeting_attendees: readonly {
    readonly displayName: string | null;
    readonly email: string | null;
  }[];
  readonly summary: {
    readonly overview: string | null;
    readonly action_items: string | null;
    readonly shorthand_bullet: string | null;
    readonly keywords: readonly string[] | null;
  };
  /** The words said. Never asked for by our adapter; here so a test can prove it never crosses. */
  readonly sentences: readonly { readonly text: string }[];
}

export const firefliesRecordedTranscript: FakeFirefliesTranscript = {
  id: "01JFAKETRANSCRIPT0000000001",
  title: "Globex renewal",
  date: Date.parse("2026-11-13T15:00:00Z"),
  transcript_url: "https://app.fireflies.ai/view/01JFAKETRANSCRIPT0000000001",
  participants: ["sam@northwind.example", "kim@globex.example"],
  meeting_attendees: [
    { displayName: "Sam Lee", email: "sam@northwind.example" },
    { displayName: null, email: "kim@globex.example" },
  ],
  summary: {
    overview:
      "Globex will renew for another year if the reporting add-on ships by March.",
    action_items:
      "**Sam Lee**\nSend the renewal quote with the add-on (12:04)\nBook a roadmap call with Globex's ops lead (18:40)\n\n**Kim**\nConfirm the seat count (20:15)",
    shorthand_bullet: "- Renewal likely\n- Reporting add-on is the blocker",
    keywords: ["renewal", "reporting"],
  },
  sentences: [{ text: "TRANSCRIPT-SENTINEL we might churn honestly" }],
};

const bodySchema = z.looseObject({
  query: z.string().optional(),
  variables: z
    .looseObject({
      fromDate: z.string().optional(),
      limit: z.number().optional(),
      skip: z.number().optional(),
      id: z.string().optional(),
    })
    .optional(),
});

/** The fields a GraphQL selection named at its top level, crudely, as a fake may. */
function asked(query: string, field: string) {
  return new RegExp(`\\b${field}\\b`, "u").test(query);
}

export class FakeFirefliesServer {
  readonly hits: string[] = [];
  readonly #key: string;
  readonly transcripts: FakeFirefliesTranscript[];
  /** Calls refused with Fireflies' rate-limit error, for a test that wants a 429. */
  limited = false;

  constructor(
    key: string,
    transcripts: readonly FakeFirefliesTranscript[] = []
  ) {
    this.#key = key;
    this.transcripts = [...transcripts];
  }

  /** The transcript with only the fields the query selected, as GraphQL answers. */
  #answerFor(transcript: FakeFirefliesTranscript, query: string) {
    // oxlint-disable-next-line anti-slop/no-known-value-widening, anti-slop/no-unsafe-dictionary-type -- GraphQL answers only the fields a query selected, so the fake builds an open object.
    const answer: Record<string, string | number | object> = {
      id: transcript.id,
      title: transcript.title,
      date: transcript.date,
      transcript_url: transcript.transcript_url,
    };
    if (asked(query, "meeting_attendees"))
      answer.meeting_attendees = transcript.meeting_attendees;
    if (asked(query, "summary")) answer.summary = transcript.summary;
    if (asked(query, "sentences")) answer.sentences = transcript.sentences;
    return answer;
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = bodySchema.parse(await request.json().catch(() => ({})));
    const query = body.query ?? "";
    const variables = body.variables ?? {};
    const operation =
      /\b(transcripts?)\s*\(/u.exec(query)?.[1] ??
      (/\buser\s*\{/u.test(query) ? "user" : "?");
    this.hits.push(`${request.method} ${url.pathname} ${operation}`);
    if (request.headers.get("authorization") !== `Bearer ${this.#key}`) {
      return Response.json(
        {
          data: null,
          errors: [
            {
              message: "Invalid API key",
              extensions: { code: "auth_failed", status: 401 },
            },
          ],
        },
        { status: 200 }
      );
    }
    if (this.limited) {
      return Response.json(
        {
          errors: [
            {
              message: "Too many requests",
              extensions: { code: "too_many_requests", status: 429 },
            },
          ],
        },
        { status: 429, headers: { "retry-after": "2" } }
      );
    }
    if (operation === "user") {
      return Response.json({
        data: { user: { name: "Sam Lee", email: "sam@northwind.example" } },
      });
    }
    if (operation === "transcripts") {
      const limit = variables.limit ?? 50;
      const skip = variables.skip ?? 0;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        return Response.json({
          errors: [
            {
              message: "limit must be 1 to 50",
              extensions: { code: "args_validation" },
            },
          ],
        });
      }
      const from =
        variables.fromDate === undefined ? 0 : Date.parse(variables.fromDate);
      const page = this.transcripts
        .filter((transcript) => transcript.date > from)
        .toSorted((a, b) => b.date - a.date)
        .slice(skip, skip + limit);
      return Response.json({
        data: { transcripts: page.map((one) => this.#answerFor(one, query)) },
      });
    }
    if (operation === "transcript") {
      const found = this.transcripts.find(
        (transcript) => transcript.id === variables.id
      );
      if (found === undefined) {
        return Response.json({
          data: { transcript: null },
          errors: [
            {
              message: "Transcript not found",
              extensions: { code: "object_not_found", status: 404 },
            },
          ],
        });
      }
      return Response.json({
        data: { transcript: this.#answerFor(found, query) },
      });
    }
    return Response.json(
      { errors: [{ message: "Unknown query" }] },
      { status: 400 }
    );
  }
}
