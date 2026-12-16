---
{
  "id": "question/triage.asks-about-training",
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
    "questionId": "asks_about_training",
    "thresholds": {}
  }
}
---
Is the user, in their latest message, asking whether what they send is used to train or improve an AI model, or who gets to keep or learn from it, in any language? False when they ask about something else that has training, a model or a filter in its name.
