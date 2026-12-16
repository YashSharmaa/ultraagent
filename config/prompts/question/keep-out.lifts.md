---
{
  "id": "question/keep-out.lifts",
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
    "questionId": "lifts_keep_out_",
    "whenTrue": "They say their {{words}} may be shared or included from now on.",
    "whenFalse": "They do not let their {{words}} be shared, or only mention it.",
    "thresholds": {}
  }
}
---
Does `latest_message` say the assistant may now give the sender's own {{words}} to people it writes to for them?
