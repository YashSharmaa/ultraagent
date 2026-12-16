---
{
  "id": "tool/report-options",
  "kind": "tool",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/report_options.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "session_id": "The browser still showing these results, so the card can carry each airline's, hotel's or product's own picture from the page.",
      "options.price_basis_shown": "What the price is for, exactly as the page writes it beside the price or in its note on prices, such as per night, for two, total for 3 nights, round trip for 2 adults, taxes extra. Leave it out where the page says nothing of it.",
      "options.ends_on": "The date it ends, from the search, such as a stay's check-out."
    }
  }
}
---
Hand back the options a results page shows, such as flights, hotels, events or products from a store, so they get a numbered card of them. Copy each field exactly as the page writes it, with the evidence_id of the reading that shows it: the name, the price with its symbol, the times, the duration and the stops, or a product's rating and delivery line. Anything the page does not show is left off, and an option whose name or price it does not show is dropped. Up to six, best first. Use it once the options are on the page, before going on to a seller.
