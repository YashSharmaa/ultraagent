---
{
  "id": "message/job.siblings",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/errands/siblings.ts (siblingsNoteOf), the rest of their message, in a worker's first message",
    "person": "founders"
  },
  "slots": {
    "others": {
      "framed": [
        "record"
      ]
    }
  }
}
---
They asked for more than this in the same message, and the rest is its own job with its own answer ({{others}}). Do only your job above, and leave the rest out of what you hand back, gaps about it included.
