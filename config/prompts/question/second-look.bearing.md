---
{
  "id": "question/second-look.bearing",
  "kind": "question",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/second-look.ts bearingQuestionFor",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "second_look_bearing",
    "options": [
      {
        "value": "corrects",
        "description": "It shows a fact in `said` is wrong."
      },
      {
        "value": "changes_plan",
        "description": "It settles something in `said` or `open` in a way that means they should do something differently from what we told them."
      },
      {
        "value": "same",
        "description": "It agrees with or only repeats what we told them."
      },
      {
        "value": "nothing_new",
        "description": "It does not bear on what they will do."
      }
    ],
    "thresholds": {}
  }
}
---
The data holds `asked` (what a person asked), `said` (facts we already told them, each said as not confirmed), `open` (what we told them we could not check, or the one thing that would change it), `call` (the order or the pick we gave them, each option with our reason; it may be empty) and `found` (what a later look at official pages found, each with its `id` and each checked against the page). Compared with what we told them, what does `found` do?
