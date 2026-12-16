---
{
  "id": "tool/delete-everything",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/rights.ts",
    "person": "founders"
  },
  "promise": [
    "They are asked to confirm first, and it cannot be undone.",
    "A receipt goes to them directly, so never say it is done yourself."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Delete everything held about the person, stop anything running for them, and send them a signed receipt saying what has to stay and why. Call this when they ask for everything or their account or data to be deleted. They are asked to confirm first, and it cannot be undone. A receipt goes to them directly, so never say it is done yourself.
