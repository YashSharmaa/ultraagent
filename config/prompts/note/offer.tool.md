---
{
  "id": "note/offer.tool",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts offerNote",
    "person": "founders"
  },
  "slots": {
    "said": "framed",
    "values": "framed",
    "tool": {
      "trusted": {
        "maxLength": 64,
        "form": "line"
      }
    }
  }
}
---
Earlier you offered: {{said}} (a yes would call {{tool}} with these values: {{values}}). If this message takes that up, do it now. If it asks about it, answer it, and the offer stands.
