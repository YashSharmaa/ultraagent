---
{
  "id": "tool/chasers-find",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/monitors.ts",
    "person": "founders"
  },
  "promise": [
    "It only reads.",
    "Show one card, with one line on what was left out, then offer a chaser on each (monitors-create, kind reply with chaseAfterDays) or a nudge for each, and send nothing without their yes."
  ],
  "tool": {
    "parameters": {
      "since": "From this date, YYYY-MM-DD. Left out, this week from Monday.",
      "quietDays": "No reply for at least this many days. Left out, 3."
    }
  }
}
---
Find what they sent that got no reply, who hasn't got back to them, what to follow up ('chase anything I sent this week that got no reply in 3 days'): their sent emails still waiting on a reply, leaving out newsletters, lists and mail that said no reply was needed, at most 20. It only reads. Show one card, with one line on what was left out, then offer a chaser on each (monitors-create, kind reply with chaseAfterDays) or a nudge for each, and send nothing without their yes.
