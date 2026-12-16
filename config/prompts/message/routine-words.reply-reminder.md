---
{
  "id": "message/routine-words.reply-reminder",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/work/cards.ts (remindRow) and agent/tools/triage.ts, a reminder to reply to someone on their inbox card",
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
Remind them to reply to {{who}} about "{{subject}}".
