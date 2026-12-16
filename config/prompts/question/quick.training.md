---
{
  "id": "question/quick.training",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_about_training",
    "whenTrue": "They want to know what happens to their words, in any language.",
    "whenFalse": "They ask about something else that has training, a model or a filter in its name.",
    "thresholds": {}
  }
}
---
Is the person writing `latest_message` asking whether what they send is used to train or improve an AI model, or who gets to keep or learn from it?
