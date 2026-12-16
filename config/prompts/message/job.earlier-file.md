---
{
  "id": "message/job.earlier-file",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/compute/workspace/earlier.ts (earlierFileLine), after what a code job about a file they sent earlier is told, naming it by its ref (HX164)",
    "person": "founders"
  },
  "slots": {
    "ref": "id",
    "kind": {
      "enum": [
        "a picture",
        "a PDF",
        "a spreadsheet or table",
        "a document",
        "a slide deck",
        "a text file",
        "a recording",
        "a video",
        "an archive",
        "a file"
      ]
    }
  }
}
---
Their file for this job is {{ref}}: {{kind}} they sent earlier in this chat. Bring it in with bring_file and that ref, and work from the file itself. Any of its rows or figures written above came from it and are theirs, never made up; check them against the file.
