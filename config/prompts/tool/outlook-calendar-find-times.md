---
{
  "id": "tool/outlook-calendar-find-times",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/outlook.ts",
    "person": "founders"
  },
  "promise": [
    "It only reads: make the invite (with videoLink for a Teams link) only after their yes."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Find meeting times across people, companies and time zones from their own Outlook calendar and any shared with them, keeping everyone else to working hours on their own clock. Each slot comes back on every person's clock, and it says plainly when no time fits everyone's hours and who each slot stretches. With `proposed`, it checks one proposed time on everyone's clock. It only reads: make the invite (with videoLink for a Teams link) only after their yes.
