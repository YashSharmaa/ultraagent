---
{
  "id": "question/quick.grave",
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
    "questionId": "is_grave",
    "whenTrue": "Someone died, is gravely ill, or may come to harm.",
    "whenFalse": "Nobody's life or health is at stake, even if something bad happened.",
    "thresholds": {}
  }
}
---
Does `latest_message` mention a death, a serious illness or someone in danger?
