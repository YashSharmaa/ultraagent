---
{
  "id": "system/call.purpose-book",
  "kind": "system",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/calls/brief.ts (callBrief), what a booking call is for (purposeOf); its venue, business, reference and name the envelope's",
    "person": "founders"
  },
  "slots": {
    "venue": {
      "trusted": {
        "maxLength": 500,
        "form": "line"
      }
    },
    "party_size": "number",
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
    "name": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    }
  }
}
---
Book a table at {{venue}} for {{party_size}} on {{date}} between {{earliest}} and {{latest}}, under {{name}}.
