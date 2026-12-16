---
{
  "id": "tool/monitors-update",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/monitors.ts",
    "person": "founders"
  },
  "promise": [
    "True to stop every one of theirs, only if they said all."
  ],
  "tool": {
    "parameters": {
      "all": "True to stop every one of theirs, only if they said all.",
      "chaseBy": "With status active, for a chaser they want brought back later: when, 'YYYY-MM-DDTHH:MM' where they are."
    }
  }
}
---
Stop, pause or restart one of their monitors, chasers or briefs by id (from monitors-list), or stop all of them with all true. A chaser waiting on them can be brought back later with status active and chaseBy.
