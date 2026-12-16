---
{
  "id": "tool/hand-cart-over",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/hand_cart_over.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {}
  }
}
---
On a store's cart or the step before payment where the payment is a card (an Australian store), hand the cart to their phone: code reads each item and the total off the page and sends them with a button to the store, so they finish there. Call it once the cart or the review page shows its total, then stop: nothing more is pressed.
