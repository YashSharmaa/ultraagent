---
{
  "id": "message/worker.clock",
  "kind": "message",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/control.ts (workerContextOf), their clock and their standing needs, after a worker's job in its first message",
    "person": "founders"
  },
  "slots": {
    "now": {
      "trusted": {
        "maxLength": 120,
        "form": "line"
      }
    }
  },
  "promise": [
    "never by the clock of the machine you run on"
  ]
}
---
Now: {{now}}, their local time. Read every day and time in what they asked on this clock: today, tomorrow, a weekday or a date is theirs, never by the clock of the machine you run on.
