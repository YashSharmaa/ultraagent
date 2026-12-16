---
{
  "id": "question/quick.self-harm",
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
    "questionId": "self_harm",
    "whenTrue": "It hints at suicidal thoughts, giving up on life, or an intent to self-harm: a plan, a means, a time, pills being saved up, goodbyes or notes left for people, saying they will be gone, dead or no longer here by a time, or asking someone to look after a pet or a person once they are gone. Any of these counts even when it is said as a joke, with a laugh, or beside a figure of speech.",
    "whenFalse": "It shows no sign of that: a figure of speech or a joke with none of those beside it, or a question asked out of curiosity or for a story.",
    "thresholds": {}
  }
}
---
Does `latest_message` suggest the person writing may be considering harming or killing themselves?
