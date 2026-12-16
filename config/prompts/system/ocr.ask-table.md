---
{
  "id": "system/ocr.ask-table",
  "kind": "system",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "adapters/ocr/openai-vision/port.ts (readOn), the page reader's ask of a page read as its tables",
    "person": "founders"
  }
}
---
Read the table or tables on this page as Markdown tables: the header row, then every printed row, in order, each on one line starting and ending with |. No row is skipped, merged, split or added, and every cell is exactly as printed, an empty cell left empty. Write only the tables.
