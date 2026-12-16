---
{
  "id": "question/keep-out.asks-keep",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/messaging/keep-out.ts saidQuestion",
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
    "questionId": "asks_keep_out_",
    "whenTrue": "They ask, in any words or language, that their {{words}} not be given, mentioned or used in what goes out for them.",
    "whenFalse": "They give it, ask about it, or say nothing about keeping their {{words}} out.",
    "thresholds": {}
  }
}
---
Does `latest_message` ask the assistant to leave the sender's own {{words}} out of what it sends to other people for them?
