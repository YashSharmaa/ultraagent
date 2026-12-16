---
{
  "id": "note/memory.keep-out.more.days",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/memory/personal_info.ts (recallUserProfile), the personal info memory's recall",
    "person": "founders"
  },
  "slots": {
    "kind": {
      "enum": [
        "phone number",
        "home address",
        "other email address",
        "date of birth",
        "passport number",
        "booking PIN",
        "card number"
      ]
    },
    "days": "number"
  }
}
---
, {{kind}} (this errand, {{days}} more days)
