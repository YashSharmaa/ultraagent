---
{
  "id": "tool/drive-make",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/drive.ts",
    "person": "founders"
  },
  "promise": [
    "Only they see it."
  ],
  "tool": {
    "parameters": {
      "file": "Words from the made file's name as it was sent here, such as \"expenses\". Left out, the latest file made in this chat that Google can turn into one.",
      "name": "Its name in Drive; default the file's title."
    }
  }
}
---
Save a file made in this chat (workbook, Word file, deck or CSV) to their Google Drive as a Sheet, Doc or Slides, and give them its link. Only they see it.
