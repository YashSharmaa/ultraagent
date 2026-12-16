---
{
  "id": "tool/manage-trip",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/travel_desk.ts",
    "person": "founders"
  },
  "promise": [
    "Never retry on unclear."
  ],
  "tool": {
    "parameters": {
      "booking": "booking_id, from list_bookings."
    }
  }
}
---
Pay a held flight or stay, change its dates, cancel it, or show its receipt, with one yes to the airline's or hotel's own terms. Never retry on unclear.
