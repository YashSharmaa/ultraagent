---
{
  "id": "message/task.no-report",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/orchestration/outcome.ts (concludeWorker), a worker that ended without finish_task, sent by agent/hooks/task-run.ts",
    "person": "founders"
  },
  "promise": [
    "Do not do anything you already did again."
  ]
}
---
You ended without calling finish_task, so nothing you found can reach them. Call finish_task now with what you found, each claim citing the evidence_id of what backs it. Do not do anything you already did again.
