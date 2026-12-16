---
{
  "id": "question/research.pick",
  "kind": "question",
  "version": 2,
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
    "questionId": "pick",
    "options": [
      {
        "value": "none",
        "description": "From these facts no option fits what they asked better than the others, not even under a condition one of the facts states."
      }
    ],
    "listed": {
      "description": "The option numbered {{number}} in `options`.",
      "at": "start"
    },
    "thresholds": {
      "pickFrom": {
        "value": 0.5,
        "safe": "up"
      }
    }
  }
}
---
From the facts under each option in `options` alone, which option fits best what the person asked in `person_asked`, for the things in `cover`? An option that fits better only under a condition one of the facts states, such as a rule of another option that their case may not meet, is still the one that fits best.
