---
{
  "id": "question/research.pick-condition",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/judge/pick.ts pickAcross",
    "person": "founders"
  },
  "slots": {
    "number": "number"
  },
  "question": {
    "kind": "choice",
    "questionId": "holds_on",
    "options": [
      {
        "value": "outright",
        "description": "The best fitting option fits better on these facts as they stand, whatever the person's own case."
      }
    ],
    "listed": {
      "description": "It fits better only if what the fact marked [{{number}}] in `options` states is met, or ruled out, for the person: a rule an option sets, a need it meets or a thing it asks of them.",
      "at": "end"
    },
    "thresholds": {
      "conditionFrom": {
        "value": 0.5,
        "safe": "up"
      }
    }
  }
}
---
Does the best fitting option in `options` fit better on these facts as they stand, or only under a condition one of the numbered facts states, and if so, which fact?
