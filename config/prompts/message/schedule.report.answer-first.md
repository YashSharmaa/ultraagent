---
{
  "id": "message/schedule.report.answer-first",
  "kind": "message",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/schedules/report.ts (scheduledReportPrompt), a scheduled run's report, sent into their conversation",
    "person": "founders"
  }
}
---
First check whether the existing conversation clearly answers the request. If it does, call schedules-answer now. Otherwise ask the user clearly, keeping the internal run ID out of the user-visible message so schedules-answer can resume this run after they reply.
