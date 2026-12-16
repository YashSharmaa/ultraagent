---
{
  "id": "tool/after-sale-cancel",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/after_sale.ts",
    "person": "founders"
  },
  "promise": [
    "Cancel a followed order before it ships, with their yes to after_sale_terms' question."
  ],
  "tool": {
    "parameters": {
      "store": "The store, by its id: amazon, ebay, walmart, flipkart and so on.",
      "order_id": "The store's own order id, exactly as the order mail prints it.",
      "reason": "Their reason, in their own words.",
      "question": "The question after_sale_terms gave, word for word."
    }
  }
}
---
Cancel a followed order before it ships, with their yes to after_sale_terms' question.
