---
{
  "id": "note/demo.eat",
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
    "web_search: three well-rated places to eat in {{where}} open tonight, each with its own link."
  ]
}
---
{{number}}. web_search: three well-rated places to eat in {{where}} open tonight, each with its own link.
