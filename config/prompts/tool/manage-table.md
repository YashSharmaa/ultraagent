---
{
  "id": "tool/manage-table",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/reservations.ts",
    "person": "founders"
  },
  "promise": [
    "A late cancel or move names its fee and goes only with accepted_fee_minor after their yes to it.",
    "Booked only when done is booked, changed or cancelled: send the receipt.",
    "Never retry on unclear.",
    "Only after they said yes to the fee a late cancel or move costs, in the currency."
  ],
  "tool": {
    "parameters": {
      "at": "The place's local time; for a change, the new one.",
      "booking_id": "From list_bookings.",
      "time_zone": "The venue's IANA zone, else theirs.",
      "no_show_fee_minor": "A no-show or late-cancel fee the place names, a card guarantee's, in the currency.",
      "accepted_fee_minor": "Only after they said yes to the fee a late cancel or move costs, in the currency."
    }
  }
}
---
Book, move or cancel a table, with one yes to that place, day, time, party, deposit and any no-show fee. A late cancel or move names its fee and goes only with accepted_fee_minor after their yes to it. Booked only when done is booked, changed or cancelled: send the receipt. Never retry on unclear.
