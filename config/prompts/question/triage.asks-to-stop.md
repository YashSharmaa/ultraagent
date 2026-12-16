---
{
  "id": "question/triage.asks-to-stop",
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
    "questionId": "asks_to_stop",
    "thresholds": {}
  }
}
---
Is the user, in their latest message, asking this assistant to stop messaging them, to stop reminders or check-ins from it, or to end this service for them, in whatever words? False when they stop something else: an errand, a search, one reminder they name, a newsletter or a joke.
