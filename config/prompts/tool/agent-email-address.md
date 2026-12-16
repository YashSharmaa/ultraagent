---
{
  "id": "tool/agent-email-address",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/agent_email.ts",
    "person": "founders"
  },
  "promise": [
    "Also says which of their addresses you accept mail from: only those, and only mail their provider confirms came from them."
  ],
  "tool": {
    "parameters": {}
  }
}
---
The person's own address for forwarding receipts, orders, bookings and bills to you, which you file, with any PDF or document attached. Makes it the first time, from their name (their first name, then .ua@...). Also says which of their addresses you accept mail from: only those, and only mail their provider confirms came from them. They can forward by hand from one of those, or set a Gmail filter to forward automatically from one of them. A filed trip is followed for changes, and a filed bill reminded of the day before it's due. To change the part before .ua, use agent-email-handle.
