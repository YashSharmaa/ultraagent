---
{
  "id": "note/offer.tool-change",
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
This message takes up what you offered, with a change: {{said}}
So call {{tool}} with these values: {{values}}, with their change made, then say in a few words what you did. Never say you can't do this.
