---
{
  "id": "message/offer-yes.checkout.rest",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts (offerJob), the job a yes to a card's pick starts: how far a store's checkout goes",
    "person": "founders"
  }
}
---
Take it as far as the step before payment, as a guest: keep the page's own default choices unless one must be made, add it to the cart or choose it, go to checkout or the booking step, and use the fixed stand-ins wherever their details are asked.
Stop at the step before payment and show that page with its total. Never pay, never enter a card, and never press what places the order.
