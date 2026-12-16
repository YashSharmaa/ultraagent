---
{
  "id": "tool/calendar-find-times",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/calendar.ts",
    "person": "founders"
  },
  "promise": [
    "It only reads: send the times in a draft, and make the invite (with videoLink for a Meet link) only after their yes."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Find times for a meeting across people, companies and time zones, from the person's own Google Calendar and any calendar shared with them, keeping everyone else to working hours on their own clock. Each slot comes back on every person's clock with the day named in each zone, and says plainly when no time sits inside everyone's hours, and who each slot stretches. With `proposed`, says one proposed time back on everyone's clock and checks it. It only reads: send the times in a draft, and make the invite (with videoLink for a Meet link) only after their yes.
