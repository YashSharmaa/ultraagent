---
{
  "id": "question/quick.eq.own-good-news",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "eq"
  },
  "question": {
    "kind": "predicate",
    "questionId": "own_good_news",
    "whenTrue": "Something good just happened to them, even if they also ask for something.",
    "whenFalse": "The news is about someone else or the world, or it is a plain update.",
    "thresholds": {}
  }
}
---
Does `latest_message` share good news from the person's own life, such as a new job, a result, a win or an engagement?
