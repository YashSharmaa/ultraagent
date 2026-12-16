---
{
  "id": "message/job.plan.card",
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
Your budget holds about {{calls}} model calls. Search and read in at most {{reading}}, several pages at once in each, then report_options, then finish_task: the photo is made for you if you have not made one.
