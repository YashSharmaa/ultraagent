---
{
  "id": "question/help.worth-it",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/proactive/help.ts worthItQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "worth_interrupting_now",
    "whenTrue": "It is about their own time, money or commitments and needs them to act or decide before it is too late: two real commitments at once, money they owe before its due date, a deadline, or a meeting with outside people that is worth preparing for.",
    "whenFalse": "It is routine or self-resolving: a marketing or newsletter mail, a receipt or a bill already paid or on autopay, a statement with nothing owed, a recurring internal standup, an overlap with a focus block, a reminder, a hold, travel time or an all-hands they can skip, or something far off.",
    "thresholds": {}
  }
}
---
Should an assistant that can see this person's calendar and mail send them `note_we_would_send` about `candidate` right now, unasked, on their phone?
