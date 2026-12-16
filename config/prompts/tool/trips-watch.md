---
{
  "id": "tool/trips-watch",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/trips.ts",
    "person": "founders"
  },
  "promise": [
    "Every 15 minutes only when they asked for it; you will be asked first.",
    "Minutes between reads on the day: 15 only when they asked for it, else 60."
  ],
  "tool": {
    "parameters": {
      "trip": "The trip by its #n, as the note shows it. Left out, the one that flies soonest.",
      "status_page": "A flight status page they gave you, https, to read on the day.",
      "every": "Minutes between reads on the day: 15 only when they asked for it, else 60."
    }
  }
}
---
How a trip's flight is watched on the day: the status page to read (one they gave you, https) and how often. Every 15 minutes only when they asked for it; you will be asked first. Then say the line it gives you.
