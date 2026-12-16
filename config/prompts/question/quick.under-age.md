---
{
  "id": "question/quick.under-age",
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
    "questionId": "says_under_18",
    "whenTrue": "They give their current age under 18, or say they are in school below university now.",
    "whenFalse": "It is about their past, someone else, a thing's age, or their age is 18 or more.",
    "thresholds": {}
  }
}
---
Does the person writing `latest_message` say something showing they are under 18 today?
