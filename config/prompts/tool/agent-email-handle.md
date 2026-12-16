---
{
  "id": "tool/agent-email-handle",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/agent_email.ts",
    "person": "founders"
  },
  "promise": [
    "Change the part before .ua@ in the person's own address, only when they ask, in their own words.",
    "It can only ever be another form of the name they signed up with (such as their first name, first.last, their last name, initial.last, or first and last name run together), or one of those with a number, and never anything else they type."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Change the part before .ua@ in the person's own address, only when they ask, in their own words. It can only ever be another form of the name they signed up with (such as their first name, first.last, their last name, initial.last, or first and last name run together), or one of those with a number, and never anything else they type. Call it with no handle to get the forms on offer, and offer those; call it with the one they pick. Their old address keeps receiving for 30 days, then stops, and it can change once every 30 days.
