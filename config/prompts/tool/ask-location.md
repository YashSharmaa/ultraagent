---
{
  "id": "tool/ask-location",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/ask_location.ts",
    "person": "founders"
  },
  "promise": [
    "Call it once, say nothing more about it in this reply, and never ask for a typed address as well."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Ask them to share where they are, with the chat's own Share location button, when what they asked needs their location (near me, around here, closest) and you do not know it. Their location comes back as their next message. Call it once, say nothing more about it in this reply, and never ask for a typed address as well.
