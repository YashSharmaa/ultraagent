---
{
  "id": "message/schedule.report.outcome",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/schedules/report.ts (scheduledReportPrompt), a scheduled run's report, sent into their conversation",
    "person": "founders"
  },
  "slots": {
    "outcome": {
      "framed": [
        "record"
      ]
    }
  }
}
---
Worker outcome: {{outcome}}
