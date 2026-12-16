---
{
  "id": "tool/report-outcome",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/report_outcome.ts",
    "person": "founders"
  },
  "promise": [
    "outcome no_update when nothing they asked about changed since the last run (they hear nothing); update when there is something they will want to know; needs_you when only they can settle it."
  ],
  "tool": {
    "parameters": {}
  }
}
---
End this scheduled run. outcome no_update when nothing they asked about changed since the last run (they hear nothing); update when there is something they will want to know; needs_you when only they can settle it. message is what they read, written to them, in a line or two. claims lists each fact in message as you read it. state is what the next run should compare against: the values you read and anything already told them.
