---
{
  "id": "question/draft-offer.said",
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
    "whenTrue": "It offers to draft that same note for them, in other words or another language.",
    "whenFalse": "It asks them something else: whether they paid, what they want, or any question that is not that offer.",
    "thresholds": {}
  }
}
---
Is the sentence in `last_sentence` the assistant making the same offer as `offer`, in any language, and asking nothing else?
