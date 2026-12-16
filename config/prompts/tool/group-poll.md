---
{
  "id": "tool/group-poll",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/groups.ts",
    "person": "founders"
  },
  "promise": [],
  "tool": {
    "parameters": {}
  }
}
---
Put a native poll to this group for the person you work for, when they ask the room to vote or decide ("where should we eat Saturday?" after you found places). The question, 2 to 10 short answers, and when it closes: A time with its offset ("2026-11-14T18:00:00+05:30"), or a wall clock on their own clock ("2026-11-14T18:00"). Left out, it runs a day. Votes are anonymous unless they asked for names (named_votes). If they want something done with the winner (book it), put that in next_step, as an instruction to you ("book a table for 6 at 8pm on Saturday"): at the close they alone are asked in their own chat. Call it once; the poll itself is the answer, so say at most one short line.
