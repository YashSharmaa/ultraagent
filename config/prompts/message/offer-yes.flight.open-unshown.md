---
{
  "id": "message/offer-yes.flight.open-unshown",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts (offerJob), the job a yes to a card's pick starts: a flight's results",
    "person": "founders"
  },
  "slots": {
    "link": {
      "framed": [
        "record",
        "model"
      ]
    },
    "number": "number",
    "title": {
      "framed": [
        "record",
        "model"
      ]
    }
  }
}
---
Open {{link}}: the flight results they were shown as a card. Find option {{number}} there: {{title}}.
