---
{
  "id": "tool/change-appointment",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/appointments.ts",
    "person": "founders"
  },
  "promise": [
    "Moved only when done is changed.",
    "Only after they said yes to the fee a late move costs.",
    "Only where the provider's form requires it."
  ],
  "tool": {
    "parameters": {
      "appointment_id": "From list_appointments.",
      "at": "The new time, the place's clock.",
      "accepted_fee_minor": "Only after they said yes to the fee a late move costs.",
      "born_on": "Only where the provider's form requires it.",
      "share": "Optional fields the person chose to give for this booking, such as insurance."
    }
  }
}
---
Move one of their appointments to a new slot from find_appointments, with one yes to the new time, its price and policy, and any fee. Moved only when done is changed.
