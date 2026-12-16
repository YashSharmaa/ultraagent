---
{
  "id": "message/job.flight.open",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/orchestration/job-kind.ts (flightAssignment), how a flight search goes: the first step, on the control plane's flight search",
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
1. Give run_browser one assignment: open {{name}} ({{address}}), search exactly what they asked (from, to, the day or days, travellers, cabin, stops), and read up to five options that meet their limits into report_options with kind flight and the browser's session_id, best first. If they gave a range of days, first find the cheapest day in it that fits on the date grid or the calendar, then read that day's results; if a day's results do not load, try the next cheapest day that fits, up to three.
