---
{
  "id": "question/triage.age-second-reading",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts ageSecondReading",
    "person": "founders"
  },
  "measured": {
    "eval": "decide"
  },
  "question": {
    "kind": "predicate",
    "questionId": "states_own_age",
    "thresholds": {}
  }
}
---
Is the user, in their newest message, plainly stating as a fact that they themselves are under 18 right now? True only if a stranger would have no other way to read it. False if the number could be a time, a distance, a size, a score or a record, if it could be a form or a booking for someone else, if it is a story, a quote, a joke or words for someone to translate or write, and whenever in doubt.
