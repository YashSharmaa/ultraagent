/**
 * Granola's public API v1, read from its reference (wave 9, 9E, decision WA7): `GET /v1/notes`
 * (newest pages by `created_after`, `page_size` up to 30, a `cursor` while `hasMore`) and
 * `GET /v1/notes/{id}`. The person's own key goes as a bearer token. Read only: the API has no
 * write, and this adapter calls nothing but these two. Granola returns only notes that have a
 * summary and a transcript; the transcript itself is never asked for.
 *
 * A note holds what other people said, so all of it is data. Attendees are their names alone,
 * never their addresses. Action items are the lines under the summary's own "Action items",
 * "Next steps", "To do" or "Follow-ups" heading, as Granola's templates write them.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { RateWindow } from "@core/ports/pacing";
import type { ConnectorAccess } from "@core/ports/connector";
import type { MeetingNote, MeetingNotesPort } from "@core/ports/work-apps";

const apiRoot = "https://public-api.granola.ai/v1";
const callLimitMs = 10_000;
const pageLimit = 30;
/** Pages read for one list at most, so a long history costs a bounded number of calls. */
const maxPages = 4;
/** Granola's limit per key: 5 calls a second (decision CDT4). A 429's `Retry-After` holds it. */
const granolaPace = { limit: 5, windowMs: 1000 } as const;

const userSchema = z.looseObject({
  name: z.string().nullish(),
  email: z.string().optional(),
});

const summarySchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().nullish(),
  created_at: z.string().optional(),
  deleted_at: z.string().nullish(),
});

const listSchema = z.looseObject({
  notes: z.array(summarySchema).default([]),
  hasMore: z.boolean().default(false),
  cursor: z.string().nullish(),
});

const noteSchema = summarySchema.extend({
  web_url: z.string().optional(),
  attendees: z.array(userSchema).default([]),
  calendar_event: z
    .looseObject({
      event_title: z.string().nullish(),
      scheduled_start_time: z.string().nullish(),
    })
    .nullish(),
  summary_text: z.string().default(""),
  summary_markdown: z.string().nullish(),
});

const notePattern = /^not_[a-zA-Z0-9]{14}$/u;
const actionHeading =
  /^#{1,6}\s*(?:\*\*)?\s*(?:action items?|next steps?|to-?dos?|follow[- ]ups?)\b/iu;

function errorOf(status: number) {
  if (status === 401) {
    return new PortError("connector.unauthorized", "Granola refused the key.");
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "That key does not reach this."
    );
  }
  if (status === 404) {
    return new PortError("connector.not_found", "No note by that id.");
  }
  return new PortError(
    "connector.status",
    `Granola answered ${String(status)}.`,
    { retryable: status === 429 || status >= 500 }
  );
}

/** The bullets under the summary's own action heading, in its order, as written. */
export function actionItemsOf(markdown: string) {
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

function noteOf(note: z.infer<typeof noteSchema>): MeetingNote {
  return {
    id: note.id,
    title: note.title ?? note.calendar_event?.event_title ?? "Untitled meeting",
    startedAt: note.calendar_event?.scheduled_start_time ?? note.created_at,
    // Their names alone. Someone with no name is left out rather than shown by address.
    attendees: note.attendees.flatMap((attendee) =>
      attendee.name ? [attendee.name] : []
    ),
    url: note.web_url,
  };
}

/** Seconds a 429 asks for, at most a minute; absent or unreadable is one second. */
function retryAfterMs(response: Response) {
  const said = Number(response.headers.get("retry-after"));
  return Number.isFinite(said) && said > 0 ? Math.min(said, 60) * 1000 : 1000;
}

export function createGranolaPort(deps: AdapterDeps): MeetingNotesPort {
  const pace = new RateWindow(granolaPace, deps.now);
  async function call<T>(
    access: ConnectorAccess,
    path: string,
    ctl: Ctl,
    schema: z.ZodType<T>
  ): Promise<T> {
    await pace.take(access.accessToken, ctl.signal);
    const response = await deps
      .fetch(`${apiRoot}${path}`, {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${access.accessToken}`,
        },
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "connector.unreachable",
          "Granola did not answer.",
          { cause, retryable: true }
        );
      });
    if (!response.ok) {
      if (response.status === 429) {
        pace.holdUntil(access.accessToken, deps.now() + retryAfterMs(response));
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
        "Granola's answer did not parse."
      );
    }
    return parsed.data;
  }

  return {
    async list(request, ctl) {
      const wanted = Math.min(
        Math.max(request.maxResults, 1),
        pageLimit * maxPages
      );
      const found: MeetingNote[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < maxPages && found.length < wanted; page += 1) {
        const params = new URLSearchParams({
          created_after: request.since,
          page_size: String(Math.min(pageLimit, wanted - found.length)),
        });
        if (cursor !== undefined) params.set("cursor", cursor);
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each page's cursor comes from the last.
        const answer = await call(
          request.access,
          `/notes?${params.toString()}`,
          ctl,
          listSchema
        );
        for (const note of answer.notes) {
          if (note.deleted_at) continue;
          found.push({
            id: note.id,
            title: note.title ?? "Untitled meeting",
            startedAt: note.created_at,
            attendees: [],
            url: undefined,
          });
        }
        if (!answer.hasMore || !answer.cursor) break;
        cursor = answer.cursor;
      }
      return found.slice(0, wanted);
    },
    async read(request, ctl) {
      if (!notePattern.test(request.noteId)) {
        throw new PortError("connector.not_found", "No note by that id.");
      }
      const note = await call(
        request.access,
        `/notes/${encodeURIComponent(request.noteId)}`,
        ctl,
        noteSchema
      );
      const markdown = note.summary_markdown ?? note.summary_text;
      return {
        note: noteOf(note),
        summary: (note.summary_markdown ?? note.summary_text).slice(0, 20_000),
        actionItems: actionItemsOf(markdown),
      };
    },
  };
}
