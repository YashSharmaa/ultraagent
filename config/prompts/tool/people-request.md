---
{
  "id": "tool/people-request",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/people-links.ts",
    "person": "founders"
  },
  "promise": [
    "Never for contacts, a team or a group chat."
  ],
  "tool": {
    "parameters": {
      "to": "Who to connect with: their handle with its \"@\" exactly as they gave it (\"@x\"), or the name of someone already in their circle (\"Mum\")."
    }
  }
}
---
Ask someone here to connect, so the two can message each other here, when they ask ("add @x", "connect me with Mum"). By handle, or by the name of someone already in their circle. Never for contacts, a team or a group chat. The other person answers in their own chat; nothing reaches them before that but the one request. The answer goes to their chat in fixed words.
