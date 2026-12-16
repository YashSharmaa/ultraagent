---
{
  "id": "message/offer-yes.checkout.open-unshown",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts (offerJob), the job a yes to a card's pick starts: a store's page",
    "person": "founders"
  },
  "slots": {
    "link": {
      "framed": [
        "record",
        "model"
      ]
    },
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
    },
    "number": "number"
  }
}
---
Open {{link}}: the page of {{title}} on {{site}}, number {{number}} on the card they were shown.
