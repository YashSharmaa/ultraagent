---
{
  "id": "note/offer.pick-up-taken",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts offerNote",
    "person": "founders"
  },
  "slots": {
    "label": "framed"
  }
}
---
This message takes up your offer to pick up {{label}} again, which could not start in code just now: call errand_control with keep_going for it, and if that cannot start either, say why in one line.
