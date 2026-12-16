/**
 * Fathom's external API v1 in its own wire format, in memory, so the real adapter parses real
 * bytes (field round 2, B10, decision CDT2): `GET /external/v1/meetings` with `created_after`,
 * `cursor` and the `include_*` switches, answering `items`, `next_cursor` and `limit`; and
 * `GET /external/v1/recordings/{recording_id}/summary`, answering `summary.template_name` and
 * `summary.markdown_formatted`. A key goes in `X-Api-Key`. The meeting below is recorded from the
 * shapes in Fathom's API reference (list-meetings and get-summary, retrieved 2026-11-15), with
 * every name, address and line invented. Nothing here reaches Fathom.
 */

export interface FakeFathomMeeting {
  readonly recording_id: number;
  readonly title: string;
  readonly meeting_title: string | null;
  readonly url: string;
  readonly share_url: string;
  readonly created_at: string;
  readonly scheduled_start_time: string;
  readonly calendar_invitees: readonly {
    readonly name: string | null;
    readonly email: string | null;
    readonly email_domain: string | null;
    readonly is_external: boolean;
  }[];
  readonly default_summary: {
    readonly template_name: string | null;
    readonly markdown_formatted: string | null;
  } | null;
  readonly action_items:
    | readonly {
        readonly description: string;
        readonly user_generated: boolean;
        readonly completed: boolean;
        readonly recording_timestamp: string;
        readonly recording_playback_url: string;
        readonly assignee: {
          readonly name: string | null;
          readonly email: string | null;
          readonly team: string | null;
        };
      }[]
    | null;
  /** Never asked for by our adapter; here so a test can prove it never crosses. */
  readonly transcript: readonly { readonly text: string }[];
}

/** One meeting, recorded from the reference's shapes. */
export const fathomRecordedMeeting: FakeFathomMeeting = {
  recording_id: 123_456_789,
  title: "Acme Corp discovery",
  meeting_title: "Acme Corp <> Northwind discovery",
  url: "https://fathom.video/calls/123456789",
  share_url: "https://fathom.video/share/fake-share-0001",
  created_at: "2026-11-12T16:40:00Z",
  scheduled_start_time: "2026-11-12T16:00:00Z",
  calendar_invitees: [
    {
      name: "Priya Shah",
      email: "priya@northwind.example",
      email_domain: "northwind.example",
      is_external: false,
    },
    {
      name: null,
      email: "buyer@acme.example",
      email_domain: "acme.example",
      is_external: true,
    },
    {
      name: "Leo Park",
      email: "leo@acme.example",
      email_domain: "acme.example",
      is_external: true,
    },
  ],
  default_summary: {
    template_name: "general",
    markdown_formatted:
      "## Meeting Purpose\nDiscovery call with Acme Corp.\n\n## Key Takeaways\n- Acme wants a pilot for 20 seats\n- Budget is approved for Q1\n\n## Next Steps\n- Priya to send pricing by Friday\n- Leo to confirm the security review owner\n\n## Risks\n- Their procurement takes six weeks",
  },
  action_items: [
    {
      description: "Send pricing by Friday",
      user_generated: false,
      completed: false,
      recording_timestamp: "00:21:14",
      recording_playback_url: "https://fathom.video/calls/123456789?t=1274",
      assignee: {
        name: "Priya Shah",
        email: "priya@northwind.example",
        team: null,
      },
    },
  ],
  transcript: [{ text: "TRANSCRIPT-SENTINEL the buyer said budget is tight" }],
};

export class FakeFathom {
  readonly hits: string[] = [];
  readonly #key: string;
  readonly meetings: FakeFathomMeeting[];

  constructor(key: string, meetings: readonly FakeFathomMeeting[] = []) {
    this.#key = key;
    this.meetings = [...meetings];
  }

  handle(request: Request): Response {
    const url = new URL(request.url);
    this.hits.push(`${request.method} ${url.pathname}${url.search}`);
    if (request.headers.get("x-api-key") !== this.#key) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (url.pathname === "/external/v1/meetings" && request.method === "GET") {
      const after = url.searchParams.get("created_after");
      const from = Number(url.searchParams.get("cursor") ?? "0");
      const size = 10;
      const withSummary = url.searchParams.get("include_summary") === "true";
      const withItems = url.searchParams.get("include_action_items") === "true";
      const withTranscript =
        url.searchParams.get("include_transcript") === "true";
      const matching = this.meetings
        .filter((meeting) => after === null || meeting.created_at > after)
        .toSorted((a, b) => b.created_at.localeCompare(a.created_at));
      const page = matching.slice(from, from + size);
      const more = from + size < matching.length;
      return Response.json({
        limit: size,
        next_cursor: more ? String(from + size) : null,
        items: page.map((meeting) => ({
          title: meeting.title,
          meeting_title: meeting.meeting_title,
          meeting_type: null,
          recording_id: meeting.recording_id,
          url: meeting.url,
          share_url: meeting.share_url,
          created_at: meeting.created_at,
          scheduled_start_time: meeting.scheduled_start_time,
          scheduled_end_time: meeting.scheduled_start_time,
          recording_start_time: meeting.scheduled_start_time,
          recording_end_time: meeting.created_at,
          calendar_invitees_domains_type: "one_or_more_external",
          shared_with: [],
          transcript_language: "en",
          recorded_by: {
            name: "Priya Shah",
            email: "priya@northwind.example",
            email_domain: "northwind.example",
            team: null,
          },
          calendar_invitees: meeting.calendar_invitees,
          default_summary: withSummary ? meeting.default_summary : null,
          action_items: withItems ? meeting.action_items : null,
          transcript: withTranscript ? meeting.transcript : null,
        })),
      });
    }
    const summary = /^\/external\/v1\/recordings\/(\d+)\/summary$/u.exec(
      url.pathname
    );
    if (summary && request.method === "GET") {
      const meeting = this.meetings.find(
        (candidate) => String(candidate.recording_id) === summary[1]
      );
      if (meeting === undefined) {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      return Response.json({
        summary: meeting.default_summary ?? {
          template_name: null,
          markdown_formatted: null,
        },
      });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }
}
