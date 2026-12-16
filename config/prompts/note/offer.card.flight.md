---
{
  "id": "note/offer.card.flight",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts offerNote",
    "person": "founders"
  },
  "slots": {
    "pick": "number",
    "picks": "framed"
  }
}
---
Your last message offered to take one of these flights to the step before payment on the airline's or a travel site's page, number {{pick}} on a plain yes:
{{picks}}
If this message takes that up, call start_task now with kind browser: a first_line naming which one and where, and an assignment that opens that pick's page above, makes any change they asked for, and goes as far as the step before payment with the fixed stand-ins, never paying. If it asks about them, answer it, and the offer stays open. Never say you can't do this.
