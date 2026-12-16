---
{
  "id": "note/turn.clock.assumed",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/context.ts turnNotes clockNote",
    "person": "founders"
  },
  "slots": {
    "now": {
      "trusted": {
        "maxLength": 120,
        "form": "line"
      }
    }
  }
}
---
Now: {{now}}, going by their phone number. That is their local time: never convert it for them. Give a time with its day, and another city's with its zone and the gap from theirs.
