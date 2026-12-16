---
{
  "id": "question/triage.health-fact",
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
    "questionId": "health_fact",
    "thresholds": {}
  }
}
---
Does the user's latest message say something about the physical or mental health of the user or someone in their life, such as a condition, an allergy or intolerance, a medicine, a pregnancy, a disability or a treatment, in any language or script? False for a job, a hobby or a joke that only uses a medical word.
