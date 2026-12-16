---
{
  "id": "message/offer-yes.flight.open",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts (offerJob), the job a yes to a card's pick starts: a flight's results, with what the card showed",
    "person": "founders"
  },
  "slots": {
    "link": {
      "framed": [
        "record"
      ]
    },
    "number": "number",
    "title": {
      "framed": [
        "record"
      ]
    },
    "shown": {
      "framed": [
        "record"
      ]
    }
  }
}
---
Open {{link}}: the flight results they were shown as a card. Find option {{number}} there: {{title}}, {{shown}}.
