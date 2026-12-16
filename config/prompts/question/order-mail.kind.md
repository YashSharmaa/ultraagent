---
{
  "id": "question/order-mail.kind",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/commerce/after-sale/order-mail.ts orderMailQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "order_mail_kind",
    "options": [
      {
        "value": "placed",
        "description": "The order was placed or confirmed."
      },
      {
        "value": "shipped",
        "description": "It shipped or was dispatched."
      },
      {
        "value": "out_for_delivery",
        "description": "It is out for delivery today."
      },
      {
        "value": "delivered",
        "description": "It was delivered."
      },
      {
        "value": "cancelled",
        "description": "The whole order was cancelled."
      },
      {
        "value": "return_started",
        "description": "A return was started, approved or has a label."
      },
      {
        "value": "refund_issued",
        "description": "Money was refunded to the buyer."
      },
      {
        "value": "other",
        "description": "A promotion, a survey, a review request, or anything else."
      }
    ],
    "thresholds": {}
  }
}
---
This is a mail from a store about one order, in `mail`. What does it tell the buyer has happened to the order?
