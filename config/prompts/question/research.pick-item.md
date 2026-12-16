---
{
  "id": "question/research.pick-item",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/research/comparison.ts pickOfGrid",
    "person": "founders"
  },
  "slots": {
    "number": "number"
  },
  "question": {
    "kind": "choice",
    "questionId": "turns_on",
    "options": [],
    "listed": {
      "description": "Item {{number}} in `cover`.",
      "at": "start"
    },
    "thresholds": {}
  }
}
---
Of the things in `cover`, which one does the choice of the best fitting option in `options` turn on most, for what the person asked in `person_asked`?
