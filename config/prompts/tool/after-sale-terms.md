---
{
  "id": "tool/after-sale-terms",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/after_sale.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "store": "The store, by its id: amazon, ebay, walmart, flipkart and so on.",
      "order_id": "The store's own order id, exactly as the order mail prints it.",
      "reason": "Their reason, in their own words."
    }
  }
}
---
Before a cancel or a return: whether it is still open, the return window and any fee, and the exact question to pass to after_sale_cancel or after_sale_return. Tell them the window and the fee before they say yes.
