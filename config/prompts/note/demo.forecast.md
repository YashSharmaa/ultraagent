---
{
  "id": "note/demo.forecast",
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
    "weather: for {{where}}, then turn its figures into one line on what to wear or pack today and tomorrow, with the figures as it gives them."
  ]
}
---
{{number}}. weather: for {{where}}, then turn its figures into one line on what to wear or pack today and tomorrow, with the figures as it gives them.
