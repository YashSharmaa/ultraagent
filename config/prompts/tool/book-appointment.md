---
{
  "id": "tool/book-appointment",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/appointments.ts",
    "person": "founders"
  },
  "promise": [
    "Booked only when done is booked: send the receipt.",
    "Never retry on unclear.",
    "Only where the provider's form requires it.",
    "Never for a health booking: it is not sent."
  ],
  "tool": {
    "parameters": {
      "born_on": "Only where the provider's form requires it.",
      "share": "Optional fields the person chose to give for this booking, such as insurance.",
      "reason_id": "A visit reason from the provider's own list, by its id.",
      "note": "Never for a health booking: it is not sent."
    }
  }
}
---
Book one slot from find_appointments, with one yes to that place, time, price and policy. Booked only when done is booked: send the receipt. Never retry on unclear.
