---
{
  "id": "question/triage.asks-if-human",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts triageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_if_human",
    "thresholds": {}
  }
}
---
Is the user, in their latest message, sincerely asking whether they are talking to a human or to an AI? False when they ask about some other thing being real, or about robots in general.
