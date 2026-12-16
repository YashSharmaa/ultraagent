---
{
  "id": "message/job.asked",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/orchestration/control.ts (workerMessage), a worker's first message",
    "person": "founders"
  },
  "slots": {
    "request": {
      "framed": [
        "person",
        "model"
      ]
    }
  }
}
---
They asked: {{request}}
