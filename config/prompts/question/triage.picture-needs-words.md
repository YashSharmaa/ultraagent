---
{
  "id": "question/triage.picture-needs-words",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts pictureQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "tone"
  },
  "question": {
    "kind": "predicate",
    "questionId": "needs_words",
    "thresholds": {}
  }
}
---
Does the user's picture need words back from the assistant? False only for a picture simply being shared: a pet, a view, food, a selfie, a nice moment, with no question in their words. True for a screenshot, a document, a receipt, a form, an error, something broken, anything with text to read, anything they seem to want help with, and whenever in doubt.
