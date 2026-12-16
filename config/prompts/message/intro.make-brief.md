---
{
  "id": "message/intro.make-brief",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/investors/intros.ts (makeIntro), a plan built in code: what the intro's draft says, which the draft offer hands the turn that writes it",
    "person": "founders"
  },
  "slots": {
    "left": {
      "framed": [
        "model"
      ]
    },
    "right": {
      "framed": [
        "model"
      ]
    }
  }
}
---
Introduce {{left}} and {{right}} to each other in one short email, only if both replied that they would like it; if either did not, draft nothing and say so.
