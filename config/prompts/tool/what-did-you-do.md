---
{
  "id": "tool/what-did-you-do",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/rights.ts",
    "person": "founders"
  },
  "promise": [
    "Call this for any way of asking what you did, whether you did something or what happened, and never answer that from what you remember, because only the record counts.",
    "Only when they ask whether you did one particular thing: sent (a message or an email to someone), paid, or booked."
  ],
  "tool": {
    "parameters": {
      "asked_whether": "Only when they ask whether you did one particular thing: sent (a message or an email to someone), paid, or booked."
    }
  }
}
---
Tell the person what you have done for them, from the audit record. Call this for any way of asking what you did, whether you did something or what happened, and never answer that from what you remember, because only the record counts. When they ask whether you did one thing, such as "did you send that to Northwind?", "did you pay it?", "did you book it?" or "did you update HubSpot?" (updated: any change in their CRM or mail), pass that kind in asked_whether, so they hear a plain yes or no from the record. It tells them itself, so add nothing afterwards.
