---
{
  "id": "message/routine-words.due",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/errands/act.ts (a chain's reminders), the day before a found item is due",
    "person": "founders"
  },
  "slots": {
    "title": {
      "framed": [
        "record"
      ]
    },
    "date": "id"
  }
}
---
{{title}}: due {{date}}.
