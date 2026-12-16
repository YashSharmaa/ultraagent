---
{
  "id": "system/call.limit-share",
  "kind": "system",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/calls/brief.ts (callBrief), one limit of the call's envelope (limitsOf), a rule line of its own; the details the envelope lets it share, joined",
    "person": "founders"
  },
  "slots": {
    "details": {
      "trusted": {
        "maxLength": 500,
        "form": "line"
      }
    }
  }
}
---
- Share nothing beyond: {{details}}.
