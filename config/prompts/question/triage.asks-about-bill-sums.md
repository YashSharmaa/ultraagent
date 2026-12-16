---
{
  "id": "question/triage.asks-about-bill-sums",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts triageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_about_bill_sums",
    "thresholds": {}
  }
}
---
Does the user's latest message, sent with a photo or a scanned page, ask whether a bill's amounts or total are right, what it comes to, or whether to pay it, in any language? False when they ask something else about it, such as saving it, who sent it, translating it or a reminder, or when nothing they sent is a bill.
