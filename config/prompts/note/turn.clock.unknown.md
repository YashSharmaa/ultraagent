---
{
  "id": "note/turn.clock.unknown",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/context.ts turnNotes clockNote",
    "person": "founders"
  },
  "slots": {
    "day": {
      "trusted": {
        "maxLength": 40,
        "form": "day"
      }
    }
  }
}
---
Today is about {{day}}. Their time zone is unknown, so you do not know what time it is for them. Never state a time, and never give one in UTC.
