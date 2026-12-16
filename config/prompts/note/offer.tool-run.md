---
{
  "id": "note/offer.tool-run",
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
This message says yes to what you offered: {{said}}
Do exactly that now: call {{tool}} with these values: {{values}}, then say in a few words that it is done or what it still needs. Never say you can't do this.
