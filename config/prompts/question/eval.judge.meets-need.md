---
{
  "id": "question/eval.judge.meets-need",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "scripts/judge-eval.ts meetsNeed",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "meets_need",
    "whenTrue": "It answers or does what the need describes.",
    "whenFalse": "It misreads the message, answers something else, or leaves the need unmet.",
    "thresholds": {}
  }
}
---
Does the reply give the person what the need in the markers describes?
