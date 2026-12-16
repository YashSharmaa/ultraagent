---
{
  "id": "note/demo.weather-somewhere",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/abilities.ts demoPlan",
    "person": "founders"
  },
  "slots": {
    "number": "number"
  },
  "promise": [
    "web_search: the weather in where they are for the next three days, then turn it into one line on what to wear or pack, with the figures."
  ]
}
---
{{number}}. web_search: the weather in where they are for the next three days, then turn it into one line on what to wear or pack, with the figures.
