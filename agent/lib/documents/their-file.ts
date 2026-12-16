/**
 * The text of a file they sent, as the model was given it, so a spreadsheet can be made from every
 * row of it without the model copying each one out. What the model was given is between the
 * markers `documentContext` puts around a file's words, and the newest that reads as transactions
 * is the one meant. The other files in the conversation come with it, by name, so the second look
 * can hold the export up against them (an invoice that spells a supplier properly). A file only the
 * start of which was given is read as that, so the ledger says what it covers (decision HX26):
 * `documentContext` says so on the line just before its frame.
 */
import type { defineTool } from "eve/tools";
import { z } from "zod";
import { readTransactions } from "@core/documents/ledger";
import type { OtherFile } from "@core/documents/second-look";
import {
  documentCutNote,
  documentFrameClose,
  documentFrameOpen,
} from "@core/media/notes";

type ModelInput = Parameters<
  Parameters<typeof defineTool>[0]["execute"]
>[1]["messages"];

const jsonText = z.string();

/** The name `documentContext` gave a file, in the words just before its frame. */
const attachedName = /They attached [^.]*? called \\"(.{1,200}?)\\"\./gu;

/** The cut note and the line break after it, as they read inside the JSON of those messages. */
const cutBeforeFrame = `${JSON.stringify(documentCutNote).slice(1, -1)}\\n`;

/**
 * Every framed file in what the model was sent. Each sits inside one text value, so in the JSON of
 * those messages it is one escaped run, and reading that run as a JSON string gives its words back.
 */
function framedFiles(messages: ModelInput) {
  const wire = JSON.stringify(messages);
  const found: OtherFile[] = [];
  let from = 0;
  for (;;) {
    const start = wire.indexOf(documentFrameOpen, from);
    if (start === -1) return found;
    const end = wire.indexOf(documentFrameClose, start);
    if (end === -1) return found;
    const run = wire.slice(start + documentFrameOpen.length, end);
    const words = jsonText.safeParse(JSON.parse(`"${run}"`));
    const lead = wire.slice(Math.max(from, start - 4000), start);
    const name = [...lead.matchAll(attachedName)].at(-1)?.[1];
    const cut = lead.endsWith(cutBeforeFrame);
    if (words.success) found.push({ name, text: words.data.trim(), cut });
    from = end + documentFrameClose.length;
  }
}

/** A file whose first lines split into cells: a table of some kind, read as one or not. */
function looksLikeATable(text: string) {
  const lines = text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(0, 6);
  return (
    lines.length >= 2 &&
    lines.filter((line) => line.split(/,|;|\t|\|/u).length >= 3).length >= 2
  );
}

/**
 * The newest file in what the model read that is a bank or card export, and every other file in
 * the conversation, once each. Its numeric dates are read in the market's order where no row
 * shows the order (`dayFirst`: day first everywhere but the US).
 */
export function theirTransactionsFile(
  messages: ModelInput,
  options: { readonly dayFirst?: boolean | undefined } = {}
) {
  const files = framedFiles(messages);
  for (const file of files.toReversed()) {
    const read = readTransactions(file.text, {
      cut: file.cut,
      dayFirst: options.dayFirst,
    });
    if (!read || read.transactions.length === 0) continue;
    const seen = new Set([file.text]);
    const others = files.filter((other) => {
      if (seen.has(other.text)) return false;
      seen.add(other.text);
      return true;
    });
    return { read, others };
  }
  return undefined;
}

/**
 * What to say when no file reads as an export: a table that is in this conversation but could
 * not be read is not absent, and asking for the same file again only gets the same file
 * (MM-STATEMENT-READER, step 10). Fixed words; nothing of their file is in them.
 */
export function noExportNote(messages: ModelInput) {
  return framedFiles(messages).some((file) => looksLikeATable(file.text))
    ? "Their file is in this conversation, but it did not read as a bank or card export: no row had a date and an amount in columns named for them. Say that, and ask which columns hold the date, the description and the amount, or for the export as their bank gives it."
    : "No bank or card export they sent is in this conversation any more. Ask them to send it again.";
}
