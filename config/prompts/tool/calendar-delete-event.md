---
{
  "id": "tool/calendar-delete-event",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/calendar.ts",
    "person": "founders"
  },
  "promise": [
    "Only when they asked for it in their own words, and it asks them first."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Delete an event from their own Google Calendar, by an id calendar-list-events handed over. Guests are told by Google. Only when they asked for it in their own words, and it asks them first.
