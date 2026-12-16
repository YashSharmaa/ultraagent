---
{
  "id": "tool/buy",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/purchases.ts",
    "person": "founders"
  },
  "promise": [
    "Never say anything is paid unless a receipt comes back.",
    "Who is buying, for a store their wallet pays: it gets these at checkout and never before."
  ],
  "tool": {
    "parameters": {
      "merchant_origin": "The store's own site, as its https address.",
      "total_minor": "The store's total, shipping and tax included.",
      "why": "What they asked for, in a sentence, for their wallet to show.",
      "checkout_url": "The store's own checkout page, if a browser reached it.",
      "cart_variants": "A Shopify store's variant ids, for a cart link.",
      "fees": "Every mandatory fee the store's total holds, such as shipping, tax or a service fee, as the checkout shows it.",
      "refund_terms": "The store's refund and cancellation terms, as its page words them. Leave out if it shows none.",
      "cancel_by": "The last moment it can be cancelled for a refund, if shown.",
      "expires_at": "When the store's price or cart stops holding, if shown.",
      "merchant_contact": "How to reach the store about the order: its help page or email.",
      "buyer": "Who is buying, for a store their wallet pays: it gets these at checkout and never before."
    }
  }
}
---
Buy something for them at a store, once they have chosen it. Give the store, its site, each item with its price, the store's total with shipping and tax, and what they asked for. They are shown exactly that, how they will pay and who sees what, and asked. Their limits are checked first. Depending on their market it either asks their wallet to approve, or sends them a link to pay on their own phone. Never say anything is paid unless a receipt comes back.
