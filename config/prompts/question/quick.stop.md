---
{
  "id": "question/quick.stop",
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
    "questionId": "asks_to_stop",
    "whenTrue": "They want this assistant out of their life, in whatever words.",
    "whenFalse": "They are stopping something else: an errand, a search, a reminder, a newsletter or a joke.",
    "thresholds": {}
  }
}
---
Is the person writing `latest_message` asking this assistant to stop messaging them, or to end this service for them?
