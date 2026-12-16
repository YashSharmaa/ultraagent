---
{
  "id": "tool/search-flights",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/booking.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "prefer": "Which option to take forward, by its numbers: what matters to them most."
    }
  }
}
---
A Google Flights link for two airports by IATA code, on dates, which opens on their phone. Real options, times and prices come from the browser: for those, start a browser job that opens this link, reads the options and takes the one they want to the airline's or travel site's last step before payment. Offers marked bookable_here can be booked with book_travel once they say yes.
