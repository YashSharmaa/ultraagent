---
{
  "id": "message/routine-words.order-track",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/orders/follow.ts (followPrompt), an order's next look",
    "person": "founders"
  },
  "slots": {
    "order": "id"
  }
}
---
order-track {{order}}: call order_track with order_id {{order}}. If update is a line, send exactly that line. If update is null, end with report_outcome no_update and say nothing.
