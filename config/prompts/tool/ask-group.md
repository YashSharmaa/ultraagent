---
{
  "id": "tool/ask-group",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/groups.ts",
    "person": "founders"
  },
  "promise": [
    "They are always asked first, with the group and the exact words."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Ask one of their groups something for them, as a native poll ("ask the family group what everyone wants for Diwali dinner"): the group by its name, the question, 2 to 10 short answers, and when it closes (A time with its offset ("2026-11-14T18:00:00+05:30"), or a wall clock on their own clock ("2026-11-14T18:00"). Left out, a day). The poll says it is asking for them, votes are anonymous unless they asked for names, and the result comes back to them here at the close. They are always asked first, with the group and the exact words.
