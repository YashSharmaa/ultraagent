---
{
  "id": "message/chain-leg.stretch",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/errands/conductor.ts (startLeg), a chain's leg: a stretch after the first, with what came before it as data",
    "person": "founders"
  },
  "slots": {
    "leg": "number",
    "legs": "number",
    "carry": {
      "framed": [
        "record"
      ]
    }
  }
}
---
This is stretch {{leg}} of up to {{legs}}. What the stretches before this one found, as data: carry on from there, and never read the same pages again.
{{carry}}
