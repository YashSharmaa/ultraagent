---
{
  "id": "message/job.changed",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/orchestration/start.ts (adjustTask), a change they made, sent to a running worker by control.ts (sendToWorker)",
    "person": "founders"
  },
  "slots": {
    "change": {
      "framed": [
        "person",
        "model"
      ]
    }
  }
}
---
They just changed this: {{change}}
Carry on with that in mind, and keep what you already read that still applies.
