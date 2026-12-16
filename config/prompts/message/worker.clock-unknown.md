---
{
  "id": "message/worker.clock-unknown",
  "kind": "message",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/control.ts (workerContextOf), their clock and their standing needs, after a worker's job in its first message",
    "person": "founders"
  },
  "slots": {
    "day": {
      "trusted": {
        "maxLength": 60,
        "form": "line"
      }
    }
  },
  "promise": [
    "Never state a clock time."
  ]
}
---
Today is about {{day}}. Their time zone is unknown, so a day they named may be a day either side of it: say which day you took it to be. Never state a clock time.
