---
{
  "id": "question/keep-out.found",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/messaging/keep-out.ts questionFor",
    "person": "founders"
  },
  "slots": {
    "words": {
      "enum": [
        "phone number",
        "home address",
        "other email address",
        "date of birth",
        "passport number",
        "booking PIN",
        "card number"
      ]
    }
  },
  "question": {
    "kind": "predicate",
    "questionId": "keeps_out_",
    "whenTrue": "It states the sender's own {{words}}, in any form or language, even spelled out.",
    "whenFalse": "It holds no {{words}} of the sender's own: only someone else's, a reference, or nothing of the kind.",
    "thresholds": {}
  }
}
---
In `outgoing`, words written for a person to send to someone else, does any part give that person's own {{words}} (theirs, not a company's, a desk's or a booking reference)?
