---
{
  "id": "question/reminder.names",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/schedules/tools.ts namesReminderQuestions",
    "person": "founders"
  },
  "slots": {
    "number": "number"
  },
  "question": {
    "kind": "predicate",
    "questionId": "names_reminder_",
    "whenTrue": "They refer to that reminder by its subject, a person, a thing or a task in it, in their own words, a synonym or another language.",
    "whenFalse": "They name another reminder, or only say 'that', 'it' or 'the reminder', the new time or the change they want (move, make, snooze, cancel).",
    "thresholds": {}
  }
}
---
Do the person's words in `message` name reminder {{number}} in `reminders` by what it is about, in any language or script?
