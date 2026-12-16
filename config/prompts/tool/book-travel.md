---
{
  "id": "tool/book-travel",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/booking.ts",
    "person": "founders"
  },
  "promise": [
    "It is booked only if this returns a reference; otherwise say plainly where it stopped and that nothing was booked.",
    "Only for an option bookable_here, where the vendor books it."
  ],
  "tool": {
    "parameters": {
      "what": "The option as they saw it, such as the flight and times.",
      "terms": "Refunds, changes, and what a hold means, as the seller words them.",
      "fees": "Every mandatory fee inside amount_minor, such as a resort fee or a tax paid at the hotel.",
      "cancel_by": "The last moment it can be cancelled for a full refund, if shown.",
      "expires_at": "When this price stops holding: the option's expires_at.",
      "seller_page": "The seller's own page for this option, or the checkout a browser reached, for them to book and pay on their phone. Give it whenever the option is not bookable_here.",
      "travellers": "Only for an option bookable_here, where the vendor books it. Left out for a seller's page."
    }
  }
}
---
Book a flight or hotel they chose, with one yes to that exact option and its total, every mandatory fee included. For an option bookable_here give the travellers, and the vendor books it. For any other, or a checkout a browser reached, give seller_page: they get the seller's own page to book and pay on their phone, and nothing of theirs is sent from here. Give the seller's refund terms, fees, cancel-by and the option's expires_at as shown. It is booked only if this returns a reference; otherwise say plainly where it stopped and that nothing was booked.
