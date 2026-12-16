---
{
  "id": "question/reminder.same-ask",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/schedules/tools.ts sameAskQuestions",
    "person": "founders"
  },
  "slots": {
    "number": "number"
  },
  "question": {
    "kind": "predicate",
    "questionId": "same_ask_",
    "whenTrue": "It reminds them of the same thing to do about the same matter, perhaps with a name, a detail or a correction added.",
    "whenFalse": "It is another thing to do, even about the same matter, or a second nudge they asked for on purpose, such as a later one in case they forget.",
    "thresholds": {}
  }
}
---
Is `new_reminder` reminder {{number}} in `reminders` asked for again, in other words, another language or more fully?
