/**
 * Fathom's external API v1, read from its reference (field round 2, B10, decision CDT2):
 * `GET /external/v1/meetings` (by `created_after`, a `next_cursor` while there is more) and
 * `GET /external/v1/recordings/{recording_id}/summary`. The person's own key goes in `X-Api-Key`.
 * Read only, and the transcript is never asked for: `include_transcript` is never sent, and the
 * transcript endpoint is never called.
 *
 * Fathom counts 60 calls a minute per key, and 30 a minute for "heavy" calls (a summary, or a
 * list with `include_summary`), so both windows are kept here and a 429's `Retry-After` holds the
 * key. A meeting holds what other people said, so all of it is data. Attendees are names alone.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import { RateWindow } from "@core/ports/pacing";
import type { MeetingNote, MeetingNotesPort } from "@core/ports/work-apps";

const apiRoot = "https://api.fathom.ai/external/v1";
const callLimitMs = 10_000;
/** Pages read for one list, or to find one meeting's title and date, at most. */
const maxPages = 4;
const lookupPages = 2;
const everyCall = { limit: 60, windowMs: 60_000 } as const;
const heavyCall = { limit: 30, windowMs: 60_000 } as const;

const inviteeSchema = z.looseObject({ name: z.string().nullish() });
const actionSchema = z.looseObject({ description: z.string() });
const meetingSchema = z.looseObject({
  recording_id: z.number().int(),
  title: z.string().nullish(),
  meeting_title: z.string().nullish(),
  url: z.string().nullish(),
  created_at: z.string().nullish(),
  scheduled_start_time: z.string().nullish(),
  recording_start_time: z.string().nullish(),
  calendar_invitees: z.array(inviteeSchema).nullish(),
  action_items: z.array(actionSchema).nullish(),
});
const listSchema = z.looseObject({
  items: z.array(meetingSchema).default([]),
  next_cursor: z.string().nullish(),
});
const summarySchema = z.looseObject({
  summary: z.looseObject({
    template_name: z.string().nullish(),
    markdown_formatted: z.string().nullish(),
  }),
});

const recordingPattern = /^\d{1,19}$/u;
const actionHeading =
  /^#{1,6}\s*(?:\*\*)?\s*(?:action items?|next steps?|to-?dos?|follow[- ]ups?)\b/iu;

/** The bullets under the summary's own action heading, in its order, as written. */
export function fathomActionItemsOf(markdown: string) {
  const items: string[] = [];
  let inside = false;
  for (const line of markdown.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (/^#{1,6}\s/u.test(trimmed)) {
      inside = actionHeading.test(trimmed);
      continue;
    }
    if (!inside) continue;
    const bullet = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/u.exec(trimmed);
    if (bullet?.[1]) items.push(bullet[1].trim().slice(0, 500));
  }
  return items.slice(0, 50);
}

function errorOf(status: number) {
  if (status === 401) {
    return new PortError("connector.unauthorized", "Fathom refused the key.");
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "That key does not reach this."
    );
  }
  if (status === 404) {
    return new PortError("connector.not_found", "No meeting by that id.");
  }
  return new PortError(
    "connector.status",
    `Fathom answered ${String(status)}.`,
    {
      retryable: status === 429 || status >= 500,
    }
  );
}

function retryAfterMs(response: Response) {
  const said = Number(response.headers.get("retry-after"));
  return Number.isFinite(said) && said > 0
    ? Math.min(said, 120) * 1000
    : 60_000;
}

/** Fathom takes a timestamp; a bare day is its first moment in UTC. */
function sinceOf(since: string) {
  return /^\d{4}-\d{2}-\d{2}$/u.test(since) ? `${since}T00:00:00Z` : since;
}

function noteOf(meeting: z.infer<typeof meetingSchema>): MeetingNote {
  return {
    id: String(meeting.recording_id),
    title: meeting.title ?? meeting.meeting_title ?? "Untitled meeting",
    startedAt:
      meeting.scheduled_start_time ??
      meeting.recording_start_time ??
      meeting.created_at ??
      undefined,
    attendees: (meeting.calendar_invitees ?? []).flatMap((invitee) =>
      invitee.name ? [invitee.name] : []
    ),
    url: meeting.url ?? undefined,
  };
}

export function createFathomPort(deps: AdapterDeps): MeetingNotesPort {
  const every = new RateWindow(everyCall, deps.now);
  const heavy = new RateWindow(heavyCall, deps.now);

  async function call<T>(
    access: ConnectorAccess,
    path: string,
    weight: "light" | "heavy",
    ctl: Ctl,
    schema: z.ZodType<T>
  ): Promise<T> {
    if (weight === "heavy") await heavy.take(access.accessToken, ctl.signal);
    await every.take(access.accessToken, ctl.signal);
    const response = await deps
      .fetch(`${apiRoot}${path}`, {
        headers: {
          accept: "application/json",
          "x-api-key": access.accessToken,
        },
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("connector.unreachable", "Fathom did not answer.", {
          cause,
          retryable: true,
        });
      });
    if (!response.ok) {
      if (response.status === 429) {
        const until = deps.now() + retryAfterMs(response);
        every.holdUntil(access.accessToken, until);
        heavy.holdUntil(access.accessToken, until);
      }
      await response.body?.cancel();
      throw errorOf(response.status);
    }
    const parsed = schema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!parsed.success) {
      throw new PortError(
        "connector.unreadable",
        "Fathom's answer did not parse."
      );
    }
    return parsed.data;
  }

  /** Meetings page by page, newest first, light calls only (no summary, no transcript). */
  async function pages(
    access: ConnectorAccess,
    params: URLSearchParams,
    limit: number,
    ctl: Ctl,
    stop: (meeting: z.infer<typeof meetingSchema>) => boolean
  ) {
    const found: z.infer<typeof meetingSchema>[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < limit; page += 1) {
      const query = new URLSearchParams(params);
      if (cursor !== undefined) query.set("cursor", cursor);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each page's cursor comes from the last.
      const answer = await call(
        access,
        `/meetings?${query.toString()}`,
        "light",
        ctl,
        listSchema
      );
      for (const meeting of answer.items) {
        found.push(meeting);
        if (stop(meeting)) return found;
      }
      if (!answer.next_cursor) break;
      cursor = answer.next_cursor;
    }
    return found;
  }

  return {
    async list(request, ctl) {
      const wanted = Math.min(Math.max(request.maxResults, 1), 100);
      const found = await pages(
        request.access,
        new URLSearchParams({ created_after: sinceOf(request.since) }),
        maxPages,
        ctl,
        () => false
      );
      return found.slice(0, wanted).map(noteOf);
    },
    async read(request, ctl) {
      if (!recordingPattern.test(request.noteId)) {
        throw new PortError("connector.not_found", "No meeting by that id.");
      }
      const said = await call(
        request.access,
        `/recordings/${request.noteId}/summary`,
        "heavy",
        ctl,
        summarySchema
      );
      const markdown = said.summary.markdown_formatted ?? "";
      // The summary has no title or day of its own, so the meeting is found on its list.
      const seen = await pages(
        request.access,
        new URLSearchParams({ include_action_items: "true" }),
        lookupPages,
        ctl,
        (meeting) => String(meeting.recording_id) === request.noteId
      );
      const meeting = seen.find(
        (candidate) => String(candidate.recording_id) === request.noteId
      );
      const listed = (meeting?.action_items ?? [])
        .map((item) => item.description.trim().slice(0, 500))
        .filter((item) => item !== "");
      return {
        note:
          meeting === undefined
            ? {
                id: request.noteId,
                title: "Fathom meeting",
                startedAt: undefined,
                attendees: [],
                url: undefined,
              }
            : noteOf(meeting),
        summary: markdown.slice(0, 20_000),
        actionItems:
          listed.length > 0
            ? listed.slice(0, 50)
            : fathomActionItemsOf(markdown),
      };
    },
  };
}
