---
{
  "id": "tool/on-behalf-reply",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/replies.ts",
    "person": "founders"
  },
  "promise": [
    "It always asks them first with the exact words, and their yes is to exactly those.",
    "It cannot react as them, and it cannot write where the other person has not written in the last 24 hours."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Send a reply, as the person, in one of their own Telegram chats they chose for this, by the chat id and name on-behalf-chats gave. Write the words they want, and show them. It always asks them first with the exact words, and their yes is to exactly those. It cannot react as them, and it cannot write where the other person has not written in the last 24 hours. The first message to anyone says it comes from an AI assistant, and that is added for you.
