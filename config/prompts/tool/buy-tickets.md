---
{
  "id": "tool/buy-tickets",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/tickets.ts",
    "person": "founders"
  },
  "promise": [
    "Bought only when done is bought: send the tickets.",
    "Never retry on unclear."
  ],
  "tool": {
    "parameters": {
      "seller": "The seller's id, from the listing's supplier.",
      "page": "The event's own ticket page, from find_events.",
      "at": "The showtime, on the venue's clock."
    }
  }
}
---
Buy the seats hold_tickets held, with one yes to those seats, every fee and the total. Bought only when done is bought: send the tickets. Never retry on unclear.
