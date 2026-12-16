---
{
  "id": "tool/calendar-update-event",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/calendar.ts",
    "person": "founders"
  },
  "promise": [
    "Give only what changes."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Change an event on their own Google Calendar, by an id calendar-list-events handed over: its title, time, place, notes or guests. Give only what changes. Guests get Google's own update. It asks them first.
