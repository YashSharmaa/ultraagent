---
{
  "id": "tool/cancel-tickets",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/tickets.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "booking_id": "From list_bookings.",
      "seller": "The seller's id, from the listing's supplier."
    }
  }
}
---
Cancel tickets bought here, with one yes that shows the seller's own refund rules. Where the seller does not let a person cancel on its order page, it says how instead.
