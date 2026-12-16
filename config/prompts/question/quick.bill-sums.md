---
{
  "id": "question/quick.bill-sums",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_about_bill_sums",
    "whenTrue": "They want a bill, an invoice or a receipt checked, added up or judged before they pay, in any language.",
    "whenFalse": "They ask something else about it, such as saving it, who sent it, translating it or a reminder, or nothing they sent is a bill.",
    "thresholds": {}
  }
}
---
Does `latest_message`, sent with a photo or a scanned page, ask whether a bill's amounts or total are right, what it comes to, or whether to pay it?
