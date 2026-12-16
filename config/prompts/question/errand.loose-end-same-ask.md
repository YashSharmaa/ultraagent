---
{
  "id": "question/errand.loose-end-same-ask",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/errands/same-ask.ts looseEndSameAskQuestions",
    "person": "founders"
  },
  "slots": {
    "number": "number"
  },
  "question": {
    "kind": "predicate",
    "questionId": "loose_end_same_",
    "whenTrue": "It is what the job does, in other words or a part of it, or, where it waits on them, the question or offer the job's answer put to them about it.",
    "whenFalse": "It is another thing to do, send or decide, even about the same matter: sending the job's results to someone, booking what the job compared, or something they said they would send.",
    "thresholds": {}
  }
}
---
Is `loose_end` {{number}} in `loose_ends` the same ask as `job`, so that the job finishing, or its answer, is all of it?
