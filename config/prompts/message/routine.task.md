---
{
  "id": "message/routine.task",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/orchestration/routine.ts (routineTaskLines), a run of their own routine, sent by agent/lib/schedules/dispatch.ts",
    "person": "founders"
  },
  "slots": {
    "prompt": {
      "framed": [
        "person",
        "model"
      ]
    }
  }
}
---
Task: {{prompt}}
