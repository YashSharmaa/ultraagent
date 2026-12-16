---
{
  "id": "message/judge.retry.invented-evidence",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/judge/verdict.ts (retryNote), the judge's note to a worker it sends back, sent by agent/hooks/task-run.ts",
    "person": "founders"
  },
  "slots": {
    "claim": {
      "framed": [
        "model"
      ]
    }
  }
}
---
This cites an id no tool gave you: "{{claim}}".
