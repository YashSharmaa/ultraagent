---
{
  "id": "system/call.purpose-change",
  "kind": "system",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/calls/brief.ts (callBrief), what a change call is for (purposeOf); its venue, business, reference and name the envelope's",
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
    "earliest": {
      "trusted": {
        "maxLength": 10,
        "form": "line"
      }
    },
    "latest": {
      "trusted": {
        "maxLength": 10,
        "form": "line"
      }
    },
    "party_size": "number"
  }
}
---
Move {{name}}'s booking at {{venue}} to {{date}} between {{earliest}} and {{latest}}, for {{party_size}}.
