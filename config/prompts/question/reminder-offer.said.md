---
{
  "id": "question/reminder-offer.said",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/messaging/offers.ts saysTheOffer",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "is_the_offer",
    "whenTrue": "It offers to set that same reminder for them, in other words or another language.",
    "whenFalse": "It asks them something else, or offers something other than that reminder.",
    "thresholds": {}
  }
}
---
Is the sentence in `last_sentence` the assistant making the same offer as `offer`, in any language, and asking nothing else?
