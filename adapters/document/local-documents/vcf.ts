/**
 * Contact cards as vCard 3.0 text (RFC 2426), the version every phone's contacts app imports
 * (decision MOF4). Only what the spec holds goes in: no photo, no link a phone would fetch, and
 * nothing that runs. Each value is escaped and each long line folded, as the ics writer does.
 */
import type { ContactSpec } from "@core/ports/document";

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

/** Family name and the rest, for N, from the name as they gave it. */
function nameParts(name: string) {
  const words = name.trim().split(/\s+/u);
  if (words.length < 2) return { family: "", given: words[0] ?? "" };
  return {
    family: words.at(-1) ?? "",
    given: words.slice(0, -1).join(" "),
  };
}

export function renderVcf(input: {
  readonly contacts: readonly ContactSpec[];
  readonly author: string;
}) {
  const product = input.author.replaceAll(/[^\w .-]/gu, "");
  const lines: string[] = [];
  for (const contact of input.contacts) {
    const { family, given } = nameParts(contact.name);
    lines.push(
      "BEGIN:VCARD",
      "VERSION:3.0",
      `PRODID:-//${product}//Contacts//EN`,
      `FN:${escaped(contact.name)}`,
      `N:${escaped(family)};${escaped(given)};;;`,
      ...(contact.phones ?? []).map(
        (phone) => `TEL;TYPE=CELL:${escaped(phone)}`
      ),
      ...(contact.emails ?? []).map(
        (email) => `EMAIL;TYPE=INTERNET:${escaped(email)}`
      ),
      ...(contact.org ? [`ORG:${escaped(contact.org)}`] : []),
      ...(contact.role ? [`TITLE:${escaped(contact.role)}`] : []),
      // The whole address as one street line: a phone shows it as written.
      ...(contact.address
        ? [`ADR;TYPE=WORK:;;${escaped(contact.address)};;;;`]
        : []),
      ...(contact.url ? [`URL:${escaped(contact.url)}`] : []),
      ...(contact.note ? [`NOTE:${escaped(contact.note)}`] : []),
      "END:VCARD"
    );
  }
  return new TextEncoder().encode(`${lines.map(folded).join("\r\n")}\r\n`);
}
