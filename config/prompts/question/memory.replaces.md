---
{
  "id": "question/memory.replaces",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/memory-search/supersede.ts supersedeRequest",
    "person": "founders"
  },
  "slots": {
    "newer": "framed",
    "older": "framed"
  },
  "question": {
    "kind": "predicate",
    "questionId": "replaces",
    "whenTrue": "The later fact changes the same thing the earlier one said, so the earlier is now out of date: a new home, job, partner, number, plan or preference in place of the old one.",
    "whenFalse": "Both can be true at once: they are about different things, or the later one only adds detail, or they are about different people.",
    "thresholds": {}
  }
}
---
Two facts one person told us, the second said later. Earlier: <fact>{{older}}</fact> Later: <fact>{{newer}}</fact> Does the later fact mean the earlier one is no longer true about them?
