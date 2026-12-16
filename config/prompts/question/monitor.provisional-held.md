---
{
  "id": "question/monitor.provisional-held",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/monitors/resolution.ts provisionalHeldQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "provisional_held",
    "whenTrue": "Every part of the reading is stated in the source text.",
    "whenFalse": "The reading says something the source does not, or the source says otherwise.",
    "thresholds": {}
  }
}
---
Does the source text in `source` itself state what `reading` says, with nothing in the reading that the source does not say?
