/**
 * A reply too long for chat, as a document: paragraphs stay paragraphs and a run of lines starting
 * with a bullet or a number becomes a list. Nothing is added or taken out, so the file says exactly
 * what the reply said.
 */
import type { DocumentBlock } from "../ports/document";

/** Past this much left over, the rest goes in a file instead of being asked about. */
export const overflowWordsForAFile = 150;

export function wordCount(text: string) {
  return text.split(/\s+/u).filter(Boolean).length;
}

const bullet = /^\s*(?:[•*\-–]|\d{1,2}[.)])\s+/u;

export function answerBlocks(text: string): DocumentBlock[] {
  const blocks: DocumentBlock[] = [];
  let items: string[] = [];
  const flush = () => {
    if (items.length > 0) blocks.push({ type: "bullets", items });
    items = [];
  };
  for (const paragraph of text.split(/\n{2,}/u)) {
    for (const line of paragraph.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      if (bullet.test(trimmed)) {
        items.push(trimmed.replace(bullet, ""));
        continue;
      }
      flush();
      blocks.push({ type: "paragraph", text: trimmed });
    }
    flush();
  }
  return blocks.length > 0
    ? blocks
    : [{ type: "paragraph", text: text.trim() || " " }];
}
