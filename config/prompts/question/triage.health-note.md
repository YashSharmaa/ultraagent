---
{
  "id": "question/triage.health-note",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts healthNoteQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "decide"
  },
  "question": {
    "kind": "predicate",
    "questionId": "health_fact",
    "thresholds": {}
  }
}
---
The user's latest message is one line an assistant keeps in its memory about a person. Is it about the physical or mental health of that person or someone in their life, such as a condition, an allergy or intolerance, a medicine, a pregnancy, a disability or a treatment, in any language or script? False for a job, a hobby or a joke that only uses a medical word.
