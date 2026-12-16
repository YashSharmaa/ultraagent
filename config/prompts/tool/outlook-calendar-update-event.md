---
{
  "id": "tool/outlook-calendar-update-event",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/outlook.ts",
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
Change an event on their own Outlook calendar, by an id outlook-calendar-list-events handed over: its title, time, place, notes or guests. Give only what changes. Guests get Outlook's own update. It asks them first.
