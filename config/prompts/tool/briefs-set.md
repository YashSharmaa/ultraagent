---
{
  "id": "tool/briefs-set",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/monitors.ts",
    "person": "founders"
  },
  "promise": [],
  "tool": {
    "parameters": {
      "brief": "morning: their day (meetings, what's due, their watches). day: the working day (meetings with prep, replies owed, chasers due, deals that moved). week: a sum-up of the week (done, slipped, who they owe).",
      "at": "When, where they are, 'HH:MM' on a 24-hour clock.",
      "days": "Which days, 0 Sunday to 6 Saturday. Weekdays are [1,2,3,4,5]. Left out: every day for morning, weekdays for day, Friday for week."
    }
  }
}
---
Set a brief that arrives at a time of theirs, in their own time zone: 'brief me every morning at 8' (morning), 'every weekday at 8am, brief me' (day: meetings with a prep, replies owed, chasers due today, deals that moved), 'every Friday at 5pm, sum up my week' (week: what got done, what slipped, who they owe). Use this, not a schedule, for a brief. Each part with nothing in it is left out. Say back in one line when it comes.
