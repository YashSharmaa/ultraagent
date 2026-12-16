---
{
  "id": "note/weather.units",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/messaging/lookup.ts weatherUnitsLine",
    "person": "founders"
  },
  "slots": {
    "temperature": {
      "enum": ["°C", "°F"]
    },
    "speed": {
      "enum": ["km/h", "mph"]
    }
  },
  "promise": [
    "the one place a number is not kept exactly as given"
  ]
}
---
Give temperatures in {{temperature}} and wind in {{speed}}, the units of their country. A result that gives a figure in other units is turned into these, rounded to a whole number: the one place a number is not kept exactly as given. If they ask for other units, use theirs.
