---
{
  "id": "tool/cancel-appointment",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/appointments.ts",
    "person": "founders"
  },
  "promise": [
    "Cancelled only when done is cancelled.",
    "Only after they said yes to the fee a late cancel costs."
  ],
  "tool": {
    "parameters": {
      "appointment_id": "From list_appointments.",
      "accepted_fee_minor": "Only after they said yes to the fee a late cancel costs."
    }
  }
}
---
Cancel one of their appointments, with one yes that shows its policy, and for a late cancel its fee. Cancelled only when done is cancelled.
