---
{
  "id": "tool/hold-tickets",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/tickets.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "seller": "The seller's id, from the listing's supplier.",
      "page": "The event's own ticket page, from find_events.",
      "at": "The showtime, on the venue's clock.",
      "rule": "Their seat rule in words: \"two together, middle, under $20\".",
      "named": "Seats they named: \"F7 and F8\"."
    }
  }
}
---
Find the seller's own page for seats at a show from find_events, with why it is handed over: nothing is held from here yet.
