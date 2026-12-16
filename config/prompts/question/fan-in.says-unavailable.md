---
{
  "id": "question/fan-in.says-unavailable",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/fan-in.ts unavailableQuestions",
    "person": "founders"
  },
  "slots": {
    "number": "number"
  },
  "question": {
    "kind": "predicate",
    "questionId": "says_unavailable_",
    "whenTrue": "It says a part of our answer to their ask could not be given, found or made.",
    "whenFalse": "It gives an answer, a figure, a fact, a pick or a source, or says how something was worked out: a finding counts even one that says no (no direct flight that day, a fare that allows no refund).",
    "thresholds": {}
  }
}
---
Does sentence {{number}} in `sentences` say that we could not give them a part of what they asked for: that an answer, a figure or a file of ours is unavailable, missing or not in the findings?
