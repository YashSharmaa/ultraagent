---
{
  "id": "note/demo.document",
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
    "make_document: a one-page weekend plan for {{where}} as a PDF, with times and one line each."
  ]
}
---
{{number}}. make_document: a one-page weekend plan for {{where}} as a PDF, with times and one line each.
