---
{
  "id": "message/routine-words.reminder",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/messaging/reminders.ts and agent/lib/messaging/action-cards.ts (setCardReminder), a reminder they asked for",
    "person": "founders"
  },
  "slots": {
    "what": {
      "framed": [
        "person",
        "record"
      ]
    }
  }
}
---
Remind them: {{what}}
