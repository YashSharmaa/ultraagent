---
{
  "id": "question/triage.eq.own-good-news",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts eqTriageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "eq"
  },
  "question": {
    "kind": "predicate",
    "questionId": "own_good_news",
    "thresholds": {}
  }
}
---
Does the user's latest message share good news from their own life, such as a new job, a result, a win or an engagement, even beside a request? False when the news is about someone else or the world, or it is a plain update.
