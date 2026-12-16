---
{
  "id": "tool/order-track",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orders/tools.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {}
  }
}
---
Where an order or a ride is now, by order_id. update is the one line to send them, or null when nothing new happened: then say nothing about it. With cancel_terms, also what a cancel would cost now.
