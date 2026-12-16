---
{
  "id": "question/quick.eq.answers-feeling",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "eq"
  },
  "question": {
    "kind": "predicate",
    "questionId": "answers_feeling",
    "whenTrue": "They share how something is going for them, good or bad, and a friend would answer that as well as anything they ask.",
    "whenFalse": "It is a plain question, request, update or thanks, with nothing about how they are.",
    "thresholds": {}
  }
}
---
Is there a feeling in `latest_message` the reply should answer?
