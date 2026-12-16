---
{
  "id": "tool/make-document.plain",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/documents.ts",
    "person": "founders"
  },
  "promise": [
    "For their own bank or card export, set xlsx and from_their_file before writing anything about it: every row is kept and categorised, suspect rows marked, never removed, with summary and subscription tabs, and a code check goes to them before the file.",
    "The result says what the file holds, read back from it: describe it from that in a line; never paste the file into chat.",
    "Nothing in a file can run: a value starting with = shows as text."
  ],
  "tool": {
    "parameters": {
      "columns": "For csv.",
      "rows": "For csv.",
      "sheets": "For xlsx you write yourself."
    }
  }
}
---
Make a real file and send it to them: pdf, docx, xlsx, pptx, csv or ics (calendar invite), when they ask for a file or an answer is too long for chat. Load the design skill before your first file in a chat. For their own bank or card export, set xlsx and from_their_file before writing anything about it: every row is kept and categorised, suspect rows marked, never removed, with summary and subscription tabs, and a code check goes to them before the file. The result says what the file holds, read back from it: describe it from that in a line; never paste the file into chat. Nothing in a file can run: a value starting with = shows as text.
