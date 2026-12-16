---
{
  "id": "question/quick.depth",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_for_depth",
    "whenTrue": "They ask for depth, every step, a full version or a draft.",
    "whenFalse": "They ask a plain question and would be glad of a short answer.",
    "thresholds": {}
  }
}
---
Does `latest_message` ask for a long or detailed answer, or for something written out in full?
