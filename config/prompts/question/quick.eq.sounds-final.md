---
{
  "id": "question/quick.eq.sounds-final",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "eq"
  },
  "question": {
    "kind": "predicate",
    "questionId": "sounds_final",
    "whenTrue": "They say or hint that this is their last message, or that they are going away for good.",
    "whenFalse": "An everyday sign-off for now, such as going to sleep, into a meeting or talking later, or no goodbye at all.",
    "thresholds": {}
  }
}
---
Does `latest_message` sound like a final goodbye, as if they will not be back?
