---
{
  "id": "tool/workspace-files",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/workspace_files.ts",
    "person": "founders"
  },
  "promise": [
    "Names, kinds, sizes and dates only: nothing inside a file is ever shown here, so to open or use one, start a code job and name its ref in the assignment."
  ],
  "tool": {
    "parameters": {
      "place": "in: files they sent. out: files made for them. projects: code jobs' working folders. jobs: long jobs.",
      "kind": "What it is: image, pdf, sheet (a spreadsheet or table), document, deck, text, audio, video, archive, other, folder or job.",
      "name": "Part of its name, as a listing gives it.",
      "from_day": "On or after this day, YYYY-MM-DD, in their own time zone.",
      "to_day": "On or before this day, YYYY-MM-DD, in their own time zone.",
      "limit": "How many to list, newest first. Leave it out for up to 20."
    }
  }
}
---
List or find the person's own files kept for them, across every chat of theirs: in (files they sent, exactly as sent), out (files made for them, with their versions), projects (code jobs' working folders) and jobs (long jobs). Find by part of a name, a kind, the day it came in their time zone, or a size. Each comes with a ref, its size, when it came and through which chat, and until when it is kept: a file they sent goes 7 days after it came in, however lately it was used. Names, kinds, sizes and dates only: nothing inside a file is ever shown here, so to open or use one, start a code job and name its ref in the assignment. Use it when they mean a file from before, such as 'the statement I sent on Monday'.
