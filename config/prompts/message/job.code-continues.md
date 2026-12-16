---
{
  "id": "message/job.code-continues",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/tasks.ts (continuingLine), after what a code job that continues an earlier one is told: our mark first, which the machine's project reads",
    "person": "founders"
  },
  "slots": {
    "task": "id",
    "handle": "number",
    "label": {
      "framed": [
        "record"
      ]
    }
  },
  "promise": [
    "Start from what it made, and change only what this asks."
  ]
}
---
[continues {{task}}] This continues their earlier code job #{{handle}} ("{{label}}"): its scripts and the files it made are in this conversation's workspace. Start from what it made, and change only what this asks.
