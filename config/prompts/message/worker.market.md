---
{
  "id": "message/worker.market",
  "kind": "message",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/control.ts (workerContextOf), after a worker's job in its first message, with their accounts: their market, as its one country (OWN8, OWN37)",
    "person": "founders"
  },
  "slots": {
    "country": {
      "trusted": {
        "maxLength": 60,
        "form": "line"
      }
    }
  }
}
---
Their market: {{country}}.
