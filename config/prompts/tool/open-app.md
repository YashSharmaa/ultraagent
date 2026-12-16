---
{
  "id": "tool/open-app",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/app.ts",
    "person": "founders"
  },
  "promise": [
    "Send them their app, which opens in this chat: what waits on their yes, their board, pages, memory, accounts and privacy."
  ],
  "tool": {
    "parameters": {
      "view": "The screen they asked for. Left out, the home screen."
    }
  }
}
---
Send them their app, which opens in this chat: what waits on their yes, their board, pages, memory, accounts and privacy. Use it when they ask for the app, settings or connections, or send /app. Add nothing after; everything in it also works in chat.
