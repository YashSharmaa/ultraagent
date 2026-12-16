---
{
  "id": "message/job.resume.pressed-at",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/orchestration/recovery.ts (resumeNote), how far a browser job got, in its next try's first message",
    "person": "founders"
  },
  "slots": {
    "button": {
      "framed": [
        "record"
      ]
    },
    "site": {
      "framed": [
        "record"
      ]
    },
    "total": {
      "framed": [
        "record"
      ]
    },
    "evidence": "id"
  },
  "promise": [
    "Nothing that commits them is pressed in this job again: read the page and tell them what it shows."
  ]
}
---
It may have pressed "{{button}}" on {{site}} at {{total}} (evidence_id {{evidence}}), and nothing shows whether that went through. Nothing that commits them is pressed in this job again: read the page and tell them what it shows.
