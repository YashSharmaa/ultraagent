---
{
  "id": "tool/hold-tickets.held-here",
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
Hold seats for a show from find_events on the seller's own site, up to the press that pays and no further: the seats, every fee, the total and the seller's refund rules. Where a buy can be made from here, it is then asked of them.
