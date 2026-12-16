---
{
  "id": "tool/search-messages",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/search_messages.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "words": "A few distinctive words to look for, such as 'restaurant Indiranagar'.",
      "since": "The earliest day to look at, YYYY-MM-DD, when they gave a time.",
      "until": "The last day to look at, YYYY-MM-DD, when they gave a time."
    }
  }
}
---
Search what they and you said earlier in their own chats, on every channel they linked, when they ask about something from a past conversation ("that restaurant we talked about last week", "what did you find yesterday about banks?", "the link you sent me on Monday"). Give a few distinctive words they would have used, and the days when they said roughly when. Each hit comes with the message after it, which is usually the answer. Messages older than what their market keeps are gone. Say what you found plainly; if nothing matches, say so and ask one short question.
