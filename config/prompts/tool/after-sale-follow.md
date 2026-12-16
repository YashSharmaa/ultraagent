---
{
  "id": "tool/after-sale-follow",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/after_sale.ts",
    "person": "founders"
  },
  "promise": [
    "Follow something they bought online anywhere (Amazon, eBay, Flipkart and so on, not an order placed here) from the store's own order mails in their connected mail, keeping the order's facts only."
  ],
  "tool": {
    "parameters": {
      "store": "The store, by its id: amazon, ebay, walmart, flipkart and so on.",
      "order_id": "The store's own order id, exactly as the order mail prints it."
    }
  }
}
---
Follow something they bought online anywhere (Amazon, eBay, Flipkart and so on, not an order placed here) from the store's own order mails in their connected mail, keeping the order's facts only. Name a store, an order id, both, or neither for every recent order.
