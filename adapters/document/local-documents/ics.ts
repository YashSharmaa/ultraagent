/**
 * A calendar invite as RFC 5545 text: one VEVENT each, at the exact moment given and in UTC on the
 * wire, so a phone shows it at the right time wherever it is. It invites nobody: there is no
 * ORGANIZER or ATTENDEE, so opening it only offers to add the event.
 */
import type { CalendarEventSpec } from "@core/ports/document";

function escaped(text: string) {
  return text
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll(/\r\n|\r|\n/gu, "\\n");
}

/** Lines longer than 75 octets go on, each continuation starting with a space. */
function folded(line: string) {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    if (size + bytes > (parts.length === 0 ? 75 : 74)) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

function utcStamp(epochMs: number) {
  return new Date(epochMs)
    .toISOString()
    .replaceAll(/[-:]/gu, "")
    .replace(/\.\d{3}/u, "");
}

const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/u.test(value);

function nextDay(day: string) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function uidOf(seed: string) {
  let hash = 2_166_136_261;
  for (const char of seed) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function renderIcs(input: {
  readonly events: readonly CalendarEventSpec[];
  readonly author: string;
  readonly createdAt: number;
}) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//${input.author.replaceAll(/[^\w .-]/gu, "")}//Documents//EN`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];
  input.events.forEach((event, index) => {
    const start = event.start;
    const when = isDay(start)
      ? [
          `DTSTART;VALUE=DATE:${start.replaceAll("-", "")}`,
          `DTEND;VALUE=DATE:${(event.end && isDay(event.end) ? event.end : nextDay(start)).replaceAll("-", "")}`,
        ]
      : [
          `DTSTART:${utcStamp(Date.parse(start))}`,
          `DTEND:${utcStamp(
            event.end && !isDay(event.end)
              ? Date.parse(event.end)
              : Date.parse(start) + 3_600_000
          )}`,
        ];
    lines.push(
      "BEGIN:VEVENT",
      `UID:${uidOf(`${event.title}|${start}|${String(index)}`)}-${input.createdAt.toString(36)}@documents.invalid`,
      `DTSTAMP:${utcStamp(input.createdAt)}`,
      ...when,
      `SUMMARY:${escaped(event.title)}`,
      ...(event.location ? [`LOCATION:${escaped(event.location)}`] : []),
      ...(event.description
        ? [`DESCRIPTION:${escaped(event.description)}`]
        : []),
      "END:VEVENT"
    );
  });
  lines.push("END:VCALENDAR");
  return new TextEncoder().encode(`${lines.map(folded).join("\r\n")}\r\n`);
}
