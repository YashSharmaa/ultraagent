---
{
  "id": "message/schedule.report.pending",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/schedules/report.ts (scheduledReportPrompt), a scheduled run's report, sent into their conversation",
    "person": "founders"
  },
  "slots": {
    "pending": {
      "framed": [
        "record"
      ]
    }
  }
}
---
Pending request: {{pending}}
