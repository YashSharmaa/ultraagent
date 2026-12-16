---
{
  "id": "tool/finish-purchase",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/purchases.ts",
    "person": "founders"
  },
  "promise": [
    "Only a receipt here means it is paid."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Finish a purchase their wallet has approved: it pays the store with the one-time token their wallet issued, and comes back with the store's receipt. Use the purchase_id buy gave. Only a receipt here means it is paid.
