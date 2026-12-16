---
{
  "id": "tool/order-cancel",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/orders/tools.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "fee_minor": "From order_track's cancel terms."
    }
  }
}
---
Cancel an order or a ride with one yes to its fee now (order_track with cancel_terms says it). A fee above that yes asks again; nothing is cancelled until done is cancelled.
