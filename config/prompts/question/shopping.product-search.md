---
{
  "id": "question/shopping.product-search",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/commerce/shopping.ts shoppingQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "is_product_search",
    "whenTrue": "They want a thing they could add to a cart: options for it, the best one, or where it is cheapest.",
    "whenFalse": "It is about a flight, a hotel, a ticket, a restaurant, a service, a subscription, a bank or insurance product, a fact, news or advice, or anything that is not a product sold in shops.",
    "thresholds": {}
  }
}
---
Is the job in `job` finding, choosing or comparing a physical product or gadget to buy from shops, such as a baby cot, a laptop sleeve or headphones, given what the person said in `person_asked`?
