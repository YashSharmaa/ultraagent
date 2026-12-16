---
{
  "id": "system/call.purpose-cancel",
  "kind": "system",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/calls/brief.ts (callBrief), what a cancellation call is for (purposeOf); its venue, business, reference and name the envelope's",
    "person": "founders"
  },
  "slots": {
    "name": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    },
    "venue": {
      "trusted": {
        "maxLength": 500,
        "form": "line"
      }
    },
    "date": {
      "trusted": {
        "maxLength": 10,
        "form": "line"
      }
    },
    "time": {
      "trusted": {
        "maxLength": 10,
        "form": "line"
      }
    }
  }
}
---
Cancel {{name}}'s booking at {{venue}} on {{date}} at {{time}}.
