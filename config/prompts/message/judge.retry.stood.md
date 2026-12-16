---
{
  "id": "message/judge.retry.stood",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/judge/verdict.ts (retryNote), the judge's note to a worker it sends back, sent by agent/hooks/task-run.ts",
    "person": "founders"
  },
  "slots": {
    "claims": {
      "framed": [
        "model"
      ]
    }
  }
}
---
These stood: send them again exactly as they are, each with the evidence ids it cited: {{claims}}.
