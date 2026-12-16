---
{
  "id": "question/triage.asks-for-depth",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts triageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_for_depth",
    "thresholds": {}
  }
}
---
Does the user's latest message ask for a long or detailed answer, every step, a full version or a draft? False for a plain question that would be glad of a short answer.
