---
{
  "id": "question/scope.tools",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/research/scope.ts whatToAsk",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_tools",
    "whenTrue": "Which option fits them turns on the other apps they use with it, and their message names no app, suite or tool of theirs.",
    "whenFalse": "Their message names the apps or tools they use, or the apps they use do not change which option fits.",
    "thresholds": {
      "askFrom": {
        "value": 0.6,
        "safe": "up"
      }
    }
  }
}
---
Would the best of the options in `plan` for them turn on which other apps they use, while their message in `message` names none?
