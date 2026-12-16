---
{
  "id": "message/chain-leg.step",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/errands/conductor.ts (startLeg), a chain's leg: what they asked, the plan's name and its step",
    "person": "founders"
  },
  "slots": {
    "plan": {
      "framed": [
        "model"
      ]
    },
    "step": {
      "framed": [
        "model"
      ]
    }
  }
}
---
{{plan}}: {{step}}
