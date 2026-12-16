---
{
  "id": "message/job.resume.stage",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/orchestration/recovery.ts (resumeNote), how far a browser job got, in its next try's first message",
    "person": "founders"
  },
  "slots": {
    "stage": {
      "enum": [
        "search",
        "cart",
        "details",
        "review",
        "confirmed",
        "unconfirmed"
      ]
    },
    "merchant": {
      "framed": [
        "record"
      ]
    }
  }
}
---
It reached the {{stage}} stage on {{merchant}}
