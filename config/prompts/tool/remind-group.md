---
{
  "id": "tool/remind-group",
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
Set a reminder that posts in this group at its time, for the person you work for ("remind us Saturday 10am to book the cab"): when (A time with its offset ("2026-11-14T18:00:00+05:30"), or a wall clock on their own clock ("2026-11-14T18:00").), and the words to post, short and in their own terms ("book the cab"). It goes as "Reminder from <their name>: <words>". Call it once and confirm in one short line with the time.
