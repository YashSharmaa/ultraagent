---
{
  "id": "message/judge.retry.settle",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/judge/verdict.ts (retryNote), the judge's note to a worker it sends back, sent by agent/hooks/task-run.ts",
    "person": "founders"
  },
  "promise": [
    "Do not do anything you already did again, and do not state anything you have not read."
  ]
}
---
Read what would settle it, or take the claim out. Do not do anything you already did again, and do not state anything you have not read. Then call finish_task once more with what stands.
