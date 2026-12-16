---
{
  "id": "tool/time-at",
  "kind": "tool",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/time_at.ts",
    "person": "founders"
  },
  "promise": [
    "Quote what comes back exactly, and never work a time out yourself.",
    "With only show_in it gives the time now there.",
    "in_minutes needs no time zone: never ask where they are for it."
  ],
  "tool": {
    "parameters": {
      "in_minutes": "Minutes from now.",
      "in_days": "Whole days on: that day at `at`, else as it starts.",
      "at": "A time on a clock: 20:00 for the next 20:00, or 2026-11-05T20:00.",
      "at_zone": "Whose clock `at` is, as an IANA name or letters. Theirs if left out.",
      "show_in": "Where to read the answer, as an IANA name or letters. Theirs if left out."
    }
  }
}
---
Use this for every time you tell them but the one now in your note: in 5 minutes, in 3 days, 8pm in Tokyo, the time in London. Quote what comes back exactly, and never work a time out yourself. Set a reminder at its exact instant. With only show_in it gives the time now there. in_minutes needs no time zone: never ask where they are for it.
