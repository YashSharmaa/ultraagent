---
{
  "id": "message/judge.retry.unproven",
  "kind": "message",
  "version": 2,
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
Nothing proves this was done, so it cannot be claimed: "{{claim}}". If it is a fact a page states about someone else, say it as that page's fact and name whose it is (for example, "Acme's site says its old plan was cancelled in 2024"); if it says we did it, take it out.
