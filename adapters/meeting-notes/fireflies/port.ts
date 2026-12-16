/**
 * Fireflies' GraphQL API, read from its reference (field round 2, B10, decision CDT2): one
 * `POST https://api.fireflies.ai/graphql` with the person's own key as a bearer token, asking
 * `transcripts` (by `fromDate`, `limit` up to 50, `skip`) or one `transcript(id:)`. Only the
 * fields below are ever selected: a meeting's title, day, link, attendees' display names and the
 * summary Fireflies wrote. `sentences`, the words said, are never selected.
 *
 * Fireflies' free plan allows 30 calls a minute and 500 a day per key, and the plan is not known
 * here, so the free plan's floor is kept for everyone (CDT4); a 429's `Retry-After` holds the key.
 * A meeting holds what other people said, so all of it is data.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import { RateWindow } from "@core/ports/pacing";
import type { MeetingNote, MeetingNotesPort } from "@core/ports/work-apps";

const endpoint = "https://api.fireflies.ai/graphql";
const callLimitMs = 10_000;
const pageLimit = 50;
const maxPages = 2;
const perMinute = { limit: 30, windowMs: 60_000 } as const;
const perDay = { limit: 500, windowMs: 86_400_000 } as const;

const listQuery =
  "query Transcripts($fromDate: DateTime, $limit: Int, $skip: Int) { transcripts(fromDate: $fromDate, limit: $limit, skip: $skip) { id title date transcript_url } }";
const readQuery =
  "query Transcript($id: String!) { transcript(id: $id) { id title date transcript_url meeting_attendees { displayName } summary { overview action_items shorthand_bullet } } }";

const listedSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().nullish(),
  date: z.number().nullish(),
  transcript_url: z.string().nullish(),
});
const transcriptSchema = listedSchema.extend({
  meeting_attendees: z
    .array(z.looseObject({ displayName: z.string().nullish() }))
    .nullish(),
  summary: z
    .looseObject({
      overview: z.string().nullish(),
      action_items: z.string().nullish(),
      shorthand_bullet: z.string().nullish(),
    })
    .nullish(),
});
const errorsSchema = z
  .array(
    z.looseObject({
      message: z.string().optional(),
      extensions: z.looseObject({ code: z.string().optional() }).optional(),
    })
  )
  .optional();
const listAnswer = z.looseObject({
  data: z
    .looseObject({ transcripts: z.array(listedSchema).nullish() })
    .nullish(),
  errors: errorsSchema,
});
const readAnswer = z.looseObject({
  data: z.looseObject({ transcript: transcriptSchema.nullish() }).nullish(),
  errors: errorsSchema,
});

const idPattern = /^[A-Za-z0-9_-]{8,64}$/u;

function errorOfCode(code: string | undefined, status: number) {
  if (code === "auth_failed" || status === 401) {
    return new PortError(
      "connector.unauthorized",
      "Fireflies refused the key."
    );
  }
  if (
    code === "forbidden" ||
    code === "require_elevated_privilege" ||
    status === 403
  ) {
    return new PortError(
      "connector.forbidden",
      "That key does not reach this."
    );
  }
  if (code === "object_not_found" || status === 404) {
    return new PortError("connector.not_found", "No meeting by that id.");
  }
  const limited = code === "too_many_requests" || status === 429;
  return new PortError(
    "connector.status",
    limited
      ? "Fireflies asked us to slow down."
      : `Fireflies answered ${String(status)}.`,
    { retryable: limited || status >= 500 }
  );
}

function retryAfterMs(response: Response) {
  const said = Number(response.headers.get("retry-after"));
  return Number.isFinite(said) && said > 0
    ? Math.min(said, 120) * 1000
    : 60_000;
}

/** Fireflies' action items: a bold name line, then that person's items with a timestamp. */
function firefliesActionItemsOf(text: string) {
  const items: string[] = [];
  let owner = "";
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const name = /^\*\*(.+?)\*\*$/u.exec(trimmed);
    if (name?.[1]) {
      owner = name[1].trim();
      continue;
    }
    const item = trimmed
      .replace(/^(?:[-*+]|\d+[.)])\s+/u, "")
      .replace(/\s*\(\d{1,2}:\d{2}(?::\d{2})?\)\s*$/u, "")
      .trim();
    if (item !== "")
      items.push((owner ? `${owner}: ${item}` : item).slice(0, 500));
  }
  return items.slice(0, 50);
}

function dayOf(epochMs: number | null | undefined) {
  return epochMs === null || epochMs === undefined || !Number.isFinite(epochMs)
    ? undefined
    : new Date(epochMs).toISOString();
}

/** The variables our two queries take, and no others. */
interface QueryVariables {
  readonly fromDate?: string;
  readonly limit?: number;
  readonly skip?: number;
  readonly id?: string;
}

function sinceOf(since: string) {
  return /^\d{4}-\d{2}-\d{2}$/u.test(since) ? `${since}T00:00:00.000Z` : since;
}

export function createFirefliesPort(deps: AdapterDeps): MeetingNotesPort {
  const minute = new RateWindow(perMinute, deps.now);
  const day = new RateWindow(perDay, deps.now);

  async function ask<
    T extends { readonly errors?: z.infer<typeof errorsSchema> },
  >(
    access: ConnectorAccess,
    query: string,
    variables: QueryVariables,
    ctl: Ctl,
    schema: z.ZodType<T>
  ): Promise<T> {
    await day.take(access.accessToken, ctl.signal);
    await minute.take(access.accessToken, ctl.signal);
    const response = await deps
      .fetch(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: `Bearer ${access.accessToken}`,
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "connector.unreachable",
          "Fireflies did not answer.",
          {
            cause,
            retryable: true,
          }
        );
      });
    if (response.status === 429) {
      minute.holdUntil(access.accessToken, deps.now() + retryAfterMs(response));
    }
    const parsed = schema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!parsed.success) {
      throw response.ok
        ? new PortError(
            "connector.unreadable",
            "Fireflies' answer did not parse."
          )
        : errorOfCode(undefined, response.status);
    }
    const first = parsed.data.errors?.[0];
    if (first !== undefined || !response.ok) {
      throw errorOfCode(first?.extensions?.code, response.status);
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
      for (let page = 0; page < maxPages && found.length < wanted; page += 1) {
        const limit = Math.min(pageLimit, wanted - found.length);
        // oxlint-disable-next-line eslint/no-await-in-loop -- Pages go one after another, within the limit.
        const answer = await ask(
          request.access,
          listQuery,
          { fromDate: sinceOf(request.since), limit, skip: found.length },
          ctl,
          listAnswer
        );
        const rows = answer.data?.transcripts ?? [];
        for (const row of rows) {
          found.push({
            id: row.id,
            title: row.title ?? "Untitled meeting",
            startedAt: dayOf(row.date),
            attendees: [],
            url: row.transcript_url ?? undefined,
          });
        }
        if (rows.length < limit) break;
      }
      return found.slice(0, wanted);
    },
    async read(request, ctl) {
      if (!idPattern.test(request.noteId)) {
        throw new PortError("connector.not_found", "No meeting by that id.");
      }
      const answer = await ask(
        request.access,
        readQuery,
        { id: request.noteId },
        ctl,
        readAnswer
      );
      const transcript = answer.data?.transcript;
      if (!transcript) {
        throw new PortError("connector.not_found", "No meeting by that id.");
      }
      const summary = [
        transcript.summary?.overview,
        transcript.summary?.shorthand_bullet,
      ]
        .map((part) => (part ?? "").trim())
        .filter((part) => part !== "")
        .join("\n\n");
      return {
        note: {
          id: transcript.id,
          title: transcript.title ?? "Untitled meeting",
          startedAt: dayOf(transcript.date),
          attendees: (transcript.meeting_attendees ?? []).flatMap((attendee) =>
            attendee.displayName ? [attendee.displayName] : []
          ),
          url: transcript.transcript_url ?? undefined,
        },
        summary: summary.slice(0, 20_000),
        actionItems: firefliesActionItemsOf(
          transcript.summary?.action_items ?? ""
        ),
      };
    },
  };
}
