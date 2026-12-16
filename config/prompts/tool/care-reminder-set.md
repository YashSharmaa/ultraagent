---
{
  "id": "tool/care-reminder-set",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/circles.ts",
    "person": "founders"
  },
  "promise": [
    "Whether anyone is told of no tap is that person's own say (their escalate line), never the setter's."
  ],
  "tool": {
    "parameters": {
      "person": "\"me\" for themselves, or who in their circle, by their name for them.",
      "words": "What it reminds them of, short, in the words given: BP tablet, insulin, call the doctor.",
      "at": "The time on that person's own clock, HH:MM.",
      "days": "Weekdays, 0 Sunday to 6 Saturday. Empty for every day."
    }
  }
}
---
A care reminder with big [Done] and [In 10 minutes] buttons, every day or on some days, at a time on the person's own clock: for themselves, or for someone in their circle who lets them set reminders ("remind Mum to take her BP tablet at 8 every morning"). It goes in that person's language, spoken too in simple mode. Whether anyone is told of no tap is that person's own say (their escalate line), never the setter's.
