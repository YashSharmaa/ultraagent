---
{
  "id": "system/call.purpose-refund",
  "kind": "system",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/calls/brief.ts (callBrief), what a refund chase call is for (purposeOf); its venue, business, reference and name the envelope's",
    "person": "founders"
  },
  "slots": {
    "business": {
      "trusted": {
        "maxLength": 500,
        "form": "line"
      }
    },
    "reference": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    }
  }
}
---
Ask {{business}} when the refund for {{reference}} will arrive.
