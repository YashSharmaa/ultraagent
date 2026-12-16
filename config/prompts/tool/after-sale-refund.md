---
{
  "id": "tool/after-sale-refund",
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
      "order_id": "The store's own order id, exactly as the order mail prints it."
    }
  }
}
---
Where a followed order's refund stands: their mail, and the store where connected. It keeps chasing until the store's own word says it landed.
