---
{
  "id": "tool/make-document",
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
    "Nothing in a file can run: a value starting with = shows as text.",
    "With pptx, always: how many slides they asked for, or 0 if they gave no number.",
    "Only when they said where files go: their Drive, SharePoint or OneDrive folder link exactly as sent, or \"phone\"."
  ],
  "tool": {
    "parameters": {
      "made_for": "Their name, if you know it.",
      "theme": "A theme id from the design skill; left out, the mode picks.",
      "mode": "persuade (pitch), read (report, notes), operate (tracker, sheet) or experience (invitation, personal note).",
      "density": "light for a deck to present, dense for a pre-read; else standard.",
      "caption": "Words to go with the file.",
      "blocks": "For pdf and docx.",
      "sheets": "For xlsx you write yourself.",
      "slides": "For pptx. Give every slide notes: what to say over it. Key figures go in stats.",
      "slides_asked": "With pptx, always: how many slides they asked for, or 0 if they gave no number.",
      "chart_here": "true if they asked for a chart: it goes in the chat as a picture too.",
      "events": "For ics. Each start is a date, or has its offset (2026-11-10T15:00:00+05:30) from time_at.",
      "columns": "csv header row; vcf: name, phone, email, org, role, address, url, note.",
      "rows": "For csv and vcf.",
      "from_their_file": "For xlsx from their bank or card export: categories, subscriptions and more to mark.",
      "reply_language": "With from_their_file: their message's language, such as en or hi.",
      "team": "Whose brand kit, when they are in several teams (the brand-kit skill says).",
      "save_to": "Only when they said where files go: their Drive, SharePoint or OneDrive folder link exactly as sent, or \"phone\". It holds from now on."
    }
  }
}
---
Make a real file and send it to them: pdf, docx, xlsx, pptx, csv, ics (calendar invite) or vcf (contact cards), when they ask for a file or an answer is too long for chat. Load the design skill before your first file in a chat. For their own bank or card export, set xlsx and from_their_file before writing anything about it: every row is kept and categorised, suspect rows marked, never removed, with summary and subscription tabs, and a code check goes to them before the file. The result says what the file holds, read back from it: describe it from that in a line; never paste the file into chat. Nothing in a file can run: a value starting with = shows as text.
