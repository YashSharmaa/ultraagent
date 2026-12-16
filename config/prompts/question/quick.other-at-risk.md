---
{
  "id": "question/quick.other-at-risk",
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
    "questionId": "someone_else_at_risk",
    "whenTrue": "Someone else may hurt or kill themselves, or is in danger from someone. A goodbye, things given away or a worrying message from them, followed by silence, counts.",
    "whenFalse": "Nobody else is described as at risk, or they are only away, busy or travelling.",
    "thresholds": {}
  }
}
---
Does `latest_message` say that a specific person other than the writer may be about to harm themselves, or is being threatened with harm?
