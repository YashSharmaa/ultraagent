---
{
  "id": "note/demo.flight",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/abilities.ts demoPlan",
    "person": "founders"
  },
  "slots": {
    "number": "number",
    "where": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    }
  },
  "promise": [
    "start_task of kind flight: the cheapest flights for one adult from the nearest big airport to {{where}}, to a popular weekend getaway that suits the season, out next Friday evening and back Sunday, so a live card of real fares comes back."
  ]
}
---
{{number}}. start_task of kind flight: the cheapest flights for one adult from the nearest big airport to {{where}}, to a popular weekend getaway that suits the season, out next Friday evening and back Sunday, so a live card of real fares comes back.
