---
{
  "id": "tool/team-invite",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/team.ts",
    "person": "founders"
  },
  "promise": [
    "Nobody is told anything by us; whoever gets it joins only by saying yes in their own chat with you.",
    "\"admin\" only when they ask for one; otherwise a member."
  ],
  "tool": {
    "parameters": {
      "team": "The team's name as they say it. Leave it out when they are in one team.",
      "role": "\"admin\" only when they ask for one; otherwise a member."
    }
  }
}
---
Make a one-time invite code for their team, for them to pass on themselves. Nobody is told anything by us; whoever gets it joins only by saying yes in their own chat with you.
