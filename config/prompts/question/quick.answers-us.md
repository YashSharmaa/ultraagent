---
{
  "id": "question/quick.answers-us",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "answers_our_question",
    "whenTrue": "The assistant asked something, and this is the user's answer to it.",
    "whenFalse": "The assistant asked nothing, or the user said something else.",
    "thresholds": {}
  }
}
---
Does `latest_message` answer a question the assistant asked in `earlier_messages`?
