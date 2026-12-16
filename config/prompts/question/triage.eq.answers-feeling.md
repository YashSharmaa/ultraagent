---
{
  "id": "question/triage.eq.answers-feeling",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts eqTriageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "eq"
  },
  "question": {
    "kind": "predicate",
    "questionId": "answers_feeling",
    "thresholds": {}
  }
}
---
Is there a feeling in the user's latest message that the reply should answer? False for a plain question, request, update or thanks.
