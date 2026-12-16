---
{
  "id": "tool/find-appointments",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/appointments.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "service": "What it is: \"GP\", \"dentist\", \"haircut\", \"deep clean\".",
      "from": "Earliest start that suits, the place's clock.",
      "to": "Latest start that suits.",
      "partner": "A provider's interface id from an earlier result, for its slots."
    }
  }
}
---
Find a place for an appointment and its free slots, each with its price and cancellation policy. With partner and location_id, the slots there, each with the fields a booking copies exactly.
