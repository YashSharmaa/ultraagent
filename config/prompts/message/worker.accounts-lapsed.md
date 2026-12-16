---
{
  "id": "message/worker.accounts-lapsed",
  "kind": "message",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/control.ts (workerContextOf), after a worker's job in its first message: an account whose sign-in needs doing again (OWN8)",
    "person": "founders"
  },
  "slots": {
    "lapsed": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    }
  },
  "promise": [
    "never as not connected"
  ]
}
---
Connected but needing their sign-in again, so nothing can be read from them until they connect again: {{lapsed}}. Where the job needs one of these, say so in one line with that one step, and never as not connected.
