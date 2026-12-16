---
{
  "id": "message/schedule.report.task",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/schedules/report.ts (scheduledReportPrompt), a scheduled run's report, sent into their conversation",
    "person": "founders"
  },
  "slots": {
    "task": {
      "framed": [
        "person",
        "model"
      ]
    }
  }
}
---
Original task: {{task}}
