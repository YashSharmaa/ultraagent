---
{
  "id": "message/job.plan",
  "kind": "message",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/limits.ts (budgetPlanLine), a small budget's plan, in a worker's first message",
    "person": "founders"
  },
  "slots": {
    "calls": "number",
    "reading": "number"
  }
}
---
Your budget holds about {{calls}} model calls. Search and read in at most {{reading}}, several pages at once in each, and keep the last for finish_task.
