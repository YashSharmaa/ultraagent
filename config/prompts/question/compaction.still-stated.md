---
{
  "id": "question/compaction.still-stated",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/judge/compaction.ts keptQuestion",
    "person": "founders"
  },
  "measured": {
    "eval": "judge"
  },
  "question": {
    "kind": "predicate",
    "questionId": "still_stated",
    "whenTrue": "A reader of the summary alone would know this.",
    "whenFalse": "A reader of the summary alone would not know this.",
    "thresholds": {
      "lostBelow": {
        "value": 0.3,
        "safe": "up"
      }
    }
  }
}
---
Does the summary still state the fact in the markers, in these words or others?
