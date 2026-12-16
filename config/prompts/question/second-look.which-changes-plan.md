---
{
  "id": "question/second-look.which-changes-plan",
  "kind": "question",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/second-look.ts whichQuestionFor",
    "person": "founders"
  },
  "slots": {
    "id": {
      "enum": [
        "f1",
        "f2",
        "f3",
        "f4",
        "f5",
        "f6"
      ]
    }
  },
  "question": {
    "kind": "choice",
    "questionId": "second_look_which",
    "options": [
      {
        "value": "none",
        "description": "No single item of `found` does that by itself."
      }
    ],
    "listed": {
      "description": "The item of `found` whose id is {{id}}.",
      "at": "start"
    },
    "thresholds": {}
  }
}
---
The data holds `asked` (what a person asked), `said` (facts we already told them, each said as not confirmed), `open` (what we told them we could not check, or the one thing that would change it), `call` (the order or the pick we gave them, each option with our reason; it may be empty) and `found` (what a later look at official pages found, each with its `id` and each checked against the page). Which one item of `found` itself settles something in `said` or `open`, or shows an option in `call` should move or be skipped, in a way that means they should do something differently from what we told them? Answer with its id, or `none` where no single item does that by itself.
