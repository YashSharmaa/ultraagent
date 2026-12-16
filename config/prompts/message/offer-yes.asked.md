---
{
  "id": "message/offer-yes.asked",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts (offerJob), the job a yes to a card's pick starts: what they asked, their yes in our words",
    "person": "founders"
  },
  "slots": {
    "title": {
      "framed": [
        "record",
        "model"
      ]
    },
    "site": {
      "framed": [
        "record",
        "model"
      ]
    }
  }
}
---
Take {{title}} on {{site}} as far as the step before payment, to checkout, and show me that page. Don't pay.
