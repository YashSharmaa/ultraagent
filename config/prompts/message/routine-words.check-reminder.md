---
{
  "id": "message/routine-words.check-reminder",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/work/cards.ts (remindRow) and agent/tools/triage.ts, a reminder to check a row of their inbox card that nobody can be answered on (SXS3-15)",
    "person": "founders"
  },
  "slots": {
    "who": {
      "framed": [
        "record"
      ]
    },
    "subject": {
      "framed": [
        "record"
      ]
    }
  }
}
---
Remind them to check "{{subject}}" from {{who}}.
