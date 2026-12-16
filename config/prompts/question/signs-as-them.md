---
{
  "id": "question/signs-as-them",
  "kind": "question",
  "version": 1,
  "class": "tunable",
  "owner": { "code": "core/turn/style-guard.ts signsAsThemQuestion", "person": "founders" },
  "question": {
    "kind": "predicate",
    "questionId": "signs_as_them",
    "whenTrue": "They asked for words to send themselves, so the name under the sign-off is theirs.",
    "whenFalse": "It is written for someone else to sign or send, on another person's behalf, or as a template for others.",
    "thresholds": { "yesFrom": { "value": 0.7, "safe": "up" } }
  }
}
---
Is the letter or message in `draft` one that the person in `person_asked` will sign and send under their own name?
