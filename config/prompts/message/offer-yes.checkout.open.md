---
{
  "id": "message/offer-yes.checkout.open",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts (offerJob), the job a yes to a card's pick starts: a store's page, with what the card showed",
    "person": "founders"
  },
  "slots": {
    "link": {
      "framed": [
        "record"
      ]
    },
    "title": {
      "framed": [
        "record"
      ]
    },
    "shown": {
      "framed": [
        "record"
      ]
    },
    "site": {
      "framed": [
        "record"
      ]
    },
    "number": "number"
  }
}
---
Open {{link}}: the page of {{title}} ({{shown}}) on {{site}}, number {{number}} on the card they were shown.
