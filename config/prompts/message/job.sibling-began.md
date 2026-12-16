---
{
  "id": "message/job.sibling-began",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/errands/siblings.ts (tellSiblingsOf), a sibling that began after it, sent to a running worker by control.ts (sendToWorker)",
    "person": "founders"
  },
  "slots": {
    "label": {
      "framed": [
        "record"
      ]
    }
  }
}
---
They also asked for {{label}} in the same message, which is its own job with its own answer: leave it out of what you hand back, gaps about it included.
