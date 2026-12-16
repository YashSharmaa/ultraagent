---
{
  "id": "tool/outlook-send",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/outlook.ts",
    "person": "founders"
  },
  "promise": [
    "Every send asks them first with who it goes to and the exact words, and their yes is to exactly that."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Send an email they asked for from their own Outlook. Every send asks them first with who it goes to and the exact words, and their yes is to exactly that. A reply goes in its conversation: give threadId. The first message to anyone says it comes from an AI assistant, and that is added for you.
