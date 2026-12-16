---
{
  "id": "system/call.limit-deposit",
  "kind": "system",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/calls/brief.ts (callBrief), one limit of the call's envelope (limitsOf), a rule line of its own; the most it may be, in the smallest unit",
    "person": "founders"
  },
  "slots": {
    "amount": "number"
  }
}
---
- A deposit of at most {{amount}} (smallest unit), agreed, never paid, on the call.
