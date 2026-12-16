---
{
  "id": "tool/order-place",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/orders/tools.ts",
    "person": "founders"
  },
  "promise": [
    "Never retry on unclear or already.",
    "Ordered only when done is placed: send the receipt.",
    "A ride whose provider texts the rider: their first name, with their yes to share it."
  ],
  "tool": {
    "parameters": {
      "rider_first_name": "A ride whose provider texts the rider: their first name, with their yes to share it.",
      "rider_phone": "A ride whose provider texts the rider: their own number, E.164."
    }
  }
}
---
Place a priced order, a grocery delivery or a ride, with one yes to exactly order_quote's for_the_yes. Ordered only when done is placed: send the receipt. Never retry on unclear or already.
