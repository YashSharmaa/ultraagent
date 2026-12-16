---
{
  "id": "message/job.flight.otherwise-site",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/orchestration/job-kind.ts (flightAssignment), how a flight search goes: one site tried next",
    "person": "founders"
  },
  "slots": {
    "name": {
      "trusted": {
        "maxLength": 120,
        "form": "line"
      }
    },
    "address": "address"
  }
}
---
 {{name}} ({{address}})
