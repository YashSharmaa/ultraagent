---
{
  "id": "message/chain-leg.make",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/errands/conductor.ts (startLeg), a chain's leg: a page or a document made from the earlier steps",
    "person": "founders"
  },
  "slots": {
    "what": {
      "enum": [
        "page",
        "document"
      ]
    },
    "label": {
      "framed": [
        "model"
      ]
    }
  }
}
---
Make a {{what}} called "{{label}}" from what the earlier steps found, below, and nothing else.
