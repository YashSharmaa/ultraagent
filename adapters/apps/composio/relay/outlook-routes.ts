/**
 * The relay's whole allowance (OLK3): every Microsoft Graph request our own `outlook-mail` and
 * `outlook-calendar` adapters make, and nothing else, read from those adapters at origin/main
 * 13e86eba on 2026-11-27 (outlook-mail/port.ts 327-689, outlook-calendar/port.ts 359-548). A
 * relayed request is checked here before anything is sent; a request off the table is refused
 * with `apps.route_refused`. `tests/compose/outlook-relay.test.ts` proves the equality both ways:
 * every request each adapter method makes is admitted, and every row here is used.
 *
 * Graph references, read 2026-11-27:
 * - learn.microsoft.com/en-us/graph/api/user-list-messages (`$search`, `$filter`, `$select`, `$top`)
 * - learn.microsoft.com/en-us/graph/api/mailfolder-list-messages (well-known `inbox`, `sentitems`)
 * - learn.microsoft.com/en-us/graph/api/message-get, attachment list, `createReply`, `move`, `send`,
 *   `update`, `delete`; user-post-messages
 * - learn.microsoft.com/en-us/graph/api/user-list-calendarview, calendar-list-calendarview,
 *   event-get, event-update, event-delete, user-post-events, calendar-post-events,
 *   calendar-getschedule
 * - learn.microsoft.com/en-us/graph/api/resources/calendar: times come back in UTC when no
 *   `Prefer: outlook.timezone` is sent, so a dropped header changes no time.
 *
 * Never on the table: adding or reading an attachment's bytes, `$expand`, `$batch`, `$value`,
 * `$count`, a `$select` naming `contentBytes`, a `$search` phrase with a quote or a backslash in it,
 * any other origin, version or user, `authorization`, and any header but `accept` and `prefer`.
 */

import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { carriesFileBytes } from "../inline-files";

const origin = "https://graph.microsoft.com";
const root = "/v1.0/me/";

/** The two fixed `Prefer` values, exactly as the adapters send them. */
const outlookPrefer = {
  mail: 'outlook.body-content-type="text"',
  calendar: 'outlook.timezone="UTC", outlook.body-content-type="text"',
} as const;

/** The mail adapter's summary fields and the calendar adapter's event fields, as they ask. */
const summaryFields: readonly string[] = [
  "id",
  "conversationId",
  "from",
  "toRecipients",
  "subject",
  "receivedDateTime",
  "internetMessageId",
  "bodyPreview",
  "categories",
  "isRead",
  "flag",
];
/** The mail adapter's headers-only listing for a records read (OWN60): who and when, no words. */
const headersFields: readonly string[] = [
  "id",
  "conversationId",
  "from",
  "toRecipients",
  "ccRecipients",
  "receivedDateTime",
];
/** The same for their sent mail, with when each was sent, the field its listing pages by (OWN99). */
const sentHeadersFields: readonly string[] = [...headersFields, "sentDateTime"];
const eventFields =
  "id,subject,start,end,isAllDay,location,body,bodyPreview,attendees,organizer,showAs,isCancelled,onlineMeeting,responseStatus,isOrganizer,type,seriesMasterId,sensitivity,originalStartTimeZone";

/** The mail adapter's own idempotency property, in its own namespace. */
const idempotencyProperty =
  "String {6a1f3c2e-8b4d-4e7a-9f05-2c7d1b8e3a46} Name idempotency";

const messageBodyKeys: readonly string[] = [
  "subject",
  "body",
  "toRecipients",
  "ccRecipients",
  "bccRecipients",
  "singleValueExtendedProperties",
];
const eventBodyKeys: readonly string[] = [
  "subject",
  "start",
  "isAllDay",
  "end",
  "location",
  "body",
  "attendees",
  "isOnlineMeeting",
  "onlineMeetingProvider",
];

const idLimit = 1024;
const idSegment = /^[A-Za-z0-9_.=%-]+$/u;

/** A control character, which no id or literal ever holds. */
function hasControl(text: string) {
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/** One `{id}` segment: encoded as the adapters encode it, and plain once decoded. */
function idOk(segment: string) {
  if (!idSegment.test(segment)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return false;
  }
  return (
    decoded !== "" &&
    decoded !== "." &&
    decoded !== ".." &&
    decoded.length <= idLimit &&
    !/[/\\?#]/u.test(decoded) &&
    !hasControl(decoded)
  );
}

/** An id inside an OData literal (`'…'`, quotes doubled), held to the same rule as a segment. */
function literalIdOk(text: string) {
  return (
    text !== "" &&
    text.length <= idLimit &&
    !text.includes("'") &&
    !/[/\\?#]/u.test(text) &&
    !hasControl(text)
  );
}

const topIn = (value: string, most: number) =>
  /^[1-9]\d{0,3}$/u.test(value) && Number(value) <= most;

/** A list of field names, each once, every one from `allowed`, none `contentBytes`. */
function selectWithin(value: string, allowed: readonly string[]) {
  const names = value.split(",");
  return (
    names.length > 0 &&
    new Set(names).size === names.length &&
    names.every(
      (name) => allowed.includes(name) && name.toLowerCase() !== "contentbytes"
    )
  );
}

/** `$search`'s one phrase in double quotes, with no quote or backslash inside it. */
const searchPhrase = (value: string) =>
  value.length >= 2 &&
  value.startsWith('"') &&
  value.endsWith('"') &&
  !/["\\]/u.test(value.slice(1, -1));

const conversationFilter = /^conversationId eq '((?:[^']|'')*)'$/u;
const keyFilterPrefix = `singleValueExtendedProperties/Any(ep: ep/id eq '${idempotencyProperty}' and ep/value eq '`;
const keyValue = /^[A-Za-z0-9_.:=-]{1,256}$/u;

function underKeyFilter(value: string) {
  if (!value.startsWith(keyFilterPrefix) || !value.endsWith("')")) {
    return false;
  }
  return keyValue.test(value.slice(keyFilterPrefix.length, -2));
}

function threadFilter(value: string) {
  const match = conversationFilter.exec(value);
  return match !== null && literalIdOk((match[1] ?? "").replaceAll("''", "'"));
}

/** An instant as `Date#toISOString` writes it, which is what the calendar adapter sends. */
const isoInstant = (value: string) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) &&
  new Date(value).toISOString() === value;

type Query = ReadonlyMap<string, string>;
type Body = JsonObject | undefined;

/** Exactly these keys, each once: every one required unless it is in `optional`. */
function keysAre(
  query: Query,
  required: readonly string[],
  optional: readonly string[] = []
) {
  const keys = [...query.keys()];
  return (
    required.every((key) => query.has(key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

function bodyKeysWithin(
  body: Body,
  allowed: readonly string[],
  required: readonly string[] = []
) {
  if (body === undefined) return false;
  const keys = Object.keys(body);
  return (
    required.every((key) => keys.includes(key)) &&
    keys.every((key) => allowed.includes(key))
  );
}

const bodyIs = (body: Body, keys: readonly string[]) =>
  body !== undefined &&
  Object.keys(body).length === keys.length &&
  keys.every((key) => Object.hasOwn(body, key));

export interface OutlookRoute {
  /** A stable name for the row, which the drift test counts. */
  readonly id: string;
  readonly family: keyof typeof outlookPrefer;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  /** The path under `/v1.0/me/`, with `{id}` for one encoded id segment. */
  readonly path: string;
  readonly query: (query: Query) => boolean;
  /** Undefined: the request carries no body at all. */
  readonly body?: ((body: Body) => boolean) | undefined;
}

const noQuery = (query: Query) => query.size === 0;
const summarySelect = (query: Query) =>
  query.get("$select") === summaryFields.join(",");
/** A listing's fields: the summary's, or a records read's who and when alone (OWN60). */
const listingSelect = (query: Query) =>
  summarySelect(query) || query.get("$select") === headersFields.join(",");

/** Every row, mail first. */
export const outlookRoutes: readonly OutlookRoute[] = [
  // search: a phrase across the mailbox.
  {
    id: "mail.search",
    family: "mail",
    method: "GET",
    path: "messages",
    query: (query) =>
      keysAre(query, ["$top", "$select", "$search"]) &&
      topIn(query.get("$top") ?? "", 1000) &&
      summarySelect(query) &&
      searchPhrase(query.get("$search") ?? ""),
  },
  // readThread, and a draft's place in its conversation.
  {
    id: "mail.thread",
    family: "mail",
    method: "GET",
    path: "messages",
    query: (query) =>
      keysAre(query, ["$filter", "$select", "$top"]) &&
      query.get("$top") === "50" &&
      threadFilter(query.get("$filter") ?? "") &&
      selectWithin(query.get("$select") ?? "", [
        ...summaryFields,
        "body",
        "hasAttachments",
        "isDraft",
      ]),
  },
  // What was already written under an approval's key.
  {
    id: "mail.under-key",
    family: "mail",
    method: "GET",
    path: "messages",
    query: (query) =>
      keysAre(query, ["$filter", "$select"]) &&
      query.get("$select") === "id,conversationId,isDraft" &&
      underKeyFilter(query.get("$filter") ?? ""),
  },
  // The newest in the inbox, asked for nothing in particular.
  {
    id: "mail.inbox",
    family: "mail",
    method: "GET",
    path: "mailFolders/inbox/messages",
    query: (query) =>
      keysAre(query, ["$top", "$select", "$orderby"]) &&
      topIn(query.get("$top") ?? "", 1000) &&
      listingSelect(query) &&
      query.get("$orderby") === "receivedDateTime desc",
  },
  // Their sent mail, newest sent first or by a phrase (WA10).
  {
    id: "mail.sent",
    family: "mail",
    method: "GET",
    path: "mailFolders/sentitems/messages",
    query: (query) =>
      keysAre(query, ["$top", "$select"], ["$orderby", "$search"]) &&
      query.has("$orderby") !== query.has("$search") &&
      topIn(query.get("$top") ?? "", 1000) &&
      (query.get("$orderby") === undefined
        ? summarySelect(query) && searchPhrase(query.get("$search") ?? "")
        : (summarySelect(query) ||
            query.get("$select") === sentHeadersFields.join(",")) &&
          query.get("$orderby") === "sentDateTime desc"),
  },
  // A sender's own way off its list (FJ3): the sender and the headers, nothing more.
  {
    id: "mail.headers",
    family: "mail",
    method: "GET",
    path: "messages/{id}",
    query: (query) =>
      keysAre(query, ["$select"]) &&
      query.get("$select") === "from,internetMessageHeaders",
  },
  // A message's files listed by name and size, never their bytes.
  {
    id: "mail.attachments",
    family: "mail",
    method: "GET",
    path: "messages/{id}/attachments",
    query: (query) =>
      keysAre(query, ["$select"]) &&
      selectWithin(query.get("$select") ?? "", ["id", "name", "size"]),
  },
  {
    id: "mail.create",
    family: "mail",
    method: "POST",
    path: "messages",
    query: noQuery,
    body: (body) => bodyIs(body, messageBodyKeys),
  },
  {
    id: "mail.reply",
    family: "mail",
    method: "POST",
    path: "messages/{id}/createReply",
    query: noQuery,
    body: (body) => body !== undefined && Object.keys(body).length === 0,
  },
  // A draft's words, read or unread, a flag.
  {
    id: "mail.patch",
    family: "mail",
    method: "PATCH",
    path: "messages/{id}",
    query: noQuery,
    body: (body) =>
      bodyIs(body, messageBodyKeys) ||
      (bodyIs(body, ["isRead"]) &&
        z.boolean().safeParse(body?.isRead).success) ||
      bodyIs(body, ["flag"]),
  },
  // Archive, back to the inbox, or Deleted Items, where they can take it back (FJ2).
  {
    id: "mail.move",
    family: "mail",
    method: "POST",
    path: "messages/{id}/move",
    query: noQuery,
    body: (body) =>
      bodyIs(body, ["destinationId"]) &&
      z
        .enum(["archive", "inbox", "deleteditems"])
        .safeParse(body?.destinationId).success,
  },
  {
    id: "mail.send",
    family: "mail",
    method: "POST",
    path: "messages/{id}/send",
    query: noQuery,
  },
  {
    id: "mail.delete",
    family: "mail",
    method: "DELETE",
    path: "messages/{id}",
    query: noQuery,
  },
  // Their own calendar's events in a window, and another of their calendars'.
  ...(["calendarView", "calendars/{id}/calendarView"] as const).map(
    (path): OutlookRoute => ({
      id: path === "calendarView" ? "calendar.view" : "calendar.view-of",
      family: "calendar",
      method: "GET",
      path,
      query: (query) =>
        keysAre(query, [
          "startDateTime",
          "endDateTime",
          "$top",
          "$select",
          "$orderby",
        ]) &&
        isoInstant(query.get("startDateTime") ?? "") &&
        isoInstant(query.get("endDateTime") ?? "") &&
        topIn(query.get("$top") ?? "", 250) &&
        query.get("$select") === eventFields &&
        query.get("$orderby") === "start/dateTime",
    })
  ),
  // Who is on an event already, before guests are added to it (cold audit 74).
  {
    id: "calendar.attendees",
    family: "calendar",
    method: "GET",
    path: "events/{id}",
    query: (query) =>
      keysAre(query, ["$select"]) && query.get("$select") === "attendees",
  },
  {
    id: "calendar.schedule",
    family: "calendar",
    method: "POST",
    path: "calendar/getSchedule",
    query: noQuery,
    body: (body) =>
      bodyIs(body, [
        "schedules",
        "startTime",
        "endTime",
        "availabilityViewInterval",
      ]),
  },
  // A new event, made once per transaction id however often it is sent.
  ...(["events", "calendars/{id}/events"] as const).map(
    (path): OutlookRoute => ({
      id: path === "events" ? "calendar.create" : "calendar.create-in",
      family: "calendar",
      method: "POST",
      path,
      query: noQuery,
      body: (body) =>
        bodyKeysWithin(
          body,
          [...eventBodyKeys, "transactionId"],
          ["transactionId"]
        ) && z.string().safeParse(body?.transactionId).success,
    })
  ),
  {
    id: "calendar.update",
    family: "calendar",
    method: "PATCH",
    path: "events/{id}",
    query: noQuery,
    body: (body) => bodyKeysWithin(body, eventBodyKeys),
  },
  {
    id: "calendar.delete",
    family: "calendar",
    method: "DELETE",
    path: "events/{id}",
    query: noQuery,
  },
];

/** Whether `path` (under `/v1.0/me/`) is `pattern`, each `{id}` one good id segment. */
function pathMatches(pattern: string, path: string) {
  const want = pattern.split("/");
  const got = path.split("/");
  return (
    want.length === got.length &&
    want.every((part, index) => {
      const segment = got[index] ?? "";
      return part === "{id}" ? idOk(segment) : segment === part;
    })
  );
}

export interface OutlookRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: JsonObject | undefined;
}

/**
 * The row a request is, or undefined: an address on Graph's own origin under `/v1.0/me/` that
 * reads back as itself, with no user, password or fragment; a method, path, query and top-level
 * body exactly as one row has them; `accept: application/json` and that row's `Prefer`, and no
 * other header at all; and no file's bytes anywhere in the body.
 */
export function outlookRouteOf(
  request: OutlookRequest
): OutlookRoute | undefined {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return undefined;
  }
  if (
    url.href !== request.url ||
    url.origin !== origin ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    request.url.includes("#") ||
    !url.pathname.startsWith(root)
  ) {
    return undefined;
  }
  const query = new Map<string, string>();
  for (const [key, value] of url.searchParams) {
    // A key twice is two readings of one request: never on the table.
    if (query.has(key)) return undefined;
    query.set(key, value);
  }
  if (
    [...query.keys()].some((key) =>
      ["$expand", "$batch", "$value", "$count"].includes(key.toLowerCase())
    )
  ) {
    return undefined;
  }
  const headerNames = Object.keys(request.headers).map((name) =>
    name.toLowerCase()
  );
  if (
    headerNames.length !== 2 ||
    !headerNames.includes("accept") ||
    !headerNames.includes("prefer")
  ) {
    return undefined;
  }
  const header = (name: string) =>
    Object.entries(request.headers).find(
      ([key]) => key.toLowerCase() === name
    )?.[1];
  if (header("accept") !== "application/json") return undefined;
  if (request.body !== undefined && carriesFileBytes(request.body)) {
    return undefined;
  }
  const path = url.pathname.slice(root.length);
  return outlookRoutes.find(
    (route) =>
      route.method === request.method &&
      header("prefer") === outlookPrefer[route.family] &&
      pathMatches(route.path, path) &&
      route.query(query) &&
      (route.body === undefined
        ? request.body === undefined
        : route.body(request.body))
  );
}
