---
{
  "id": "message/job.resume.last-page",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/orchestration/recovery.ts (resumeNote), how far a browser job got, in its next try's first message",
    "person": "founders"
  },
  "slots": {
    "title": {
      "framed": [
        "record"
      ]
    },
    "url": {
      "framed": [
        "record"
      ]
    }
  }
}
---
The last page it read was "{{title}}" at {{url}}: open that page again rather than starting the search over.
