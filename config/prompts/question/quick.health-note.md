---
{
  "id": "question/quick.health-note",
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
    "whenTrue": "It names a health fact about them or someone close, in any language or script, however it is worded.",
    "whenFalse": "It is about a job, a hobby or a joke that only uses a medical word, or about nobody's health.",
    "thresholds": {}
  }
}
---
`latest_message` is one line an assistant keeps in its memory about a person. Is it about the physical or mental health of that person or someone in their life: a condition, an allergy or intolerance, a medicine, a pregnancy, a disability or a treatment?
