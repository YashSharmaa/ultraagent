---
{
  "id": "tool/trips-share",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/trips.ts",
    "person": "founders"
  },
  "promise": [
    "Pin a trip's itinerary in one of their groups (\"put the Goa trip in the family group\"): its flights and times only, never the booking reference or their receipts, changing in place as the trip does.",
    "They are always asked first, with the group named."
  ],
  "tool": {
    "parameters": {
      "trip": "The trip by its #n, as the note shows it. Left out, the one that flies soonest.",
      "group": "The group by its name, as they said it."
    }
  }
}
---
Pin a trip's itinerary in one of their groups ("put the Goa trip in the family group"): its flights and times only, never the booking reference or their receipts, changing in place as the trip does. They are always asked first, with the group named.
