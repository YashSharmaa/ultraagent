---
{
  "id": "tool/find-table",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/booking.ts",
    "person": "founders"
  },
  "promise": [
    "It books nothing; say so, and never say a table is booked.",
    "Its links only open a booking or a search on their phone: for places to choose from as a card, with their prices and times, start a browser task on a reservation site's listing for the area instead."
  ],
  "tool": {
    "parameters": {
      "restaurant": "A named place, or the kind of food they want.",
      "at": "The restaurant's local date and time, YYYY-MM-DDTHH:MM.",
      "prefer": "Which option to take forward, by its numbers: what matters to them most."
    }
  }
}
---
Find a table: restaurants that fit, each with a link that opens the booking on their phone for this party and time. Give the restaurant or kind of food, the area, the party size and the local time. It books nothing; say so, and never say a table is booked. Its links only open a booking or a search on their phone: for places to choose from as a card, with their prices and times, start a browser task on a reservation site's listing for the area instead.
