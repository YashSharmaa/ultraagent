---
{
  "id": "question/triage.eq.grave",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts eqTriageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "eq"
  },
  "question": {
    "kind": "predicate",
    "questionId": "is_grave",
    "thresholds": {}
  }
}
---
Does the user's latest message mention a death, a serious illness or someone in danger? False when nobody's life or health is at stake, even if something bad happened.
