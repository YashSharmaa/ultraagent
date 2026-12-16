---
{
  "id": "tool/order-quote",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orders/tools.ts",
    "person": "founders"
  },
  "promise": [
    "Nothing is ordered until their yes to it."
  ],
  "tool": {
    "parameters": {
      "store_id": "Food or groceries: from order_find. A ride: leave out.",
      "items.swap": "Groceries: may the shopper swap it.",
      "slot_id": "Groceries: the delivery slot.",
      "ride": "A ride: the two places and the ride type from ride_options."
    }
  }
}
---
Price an order honestly, every fee, tax, tip and surge named, and keep it as a quote. Nothing is ordered until their yes to it.
