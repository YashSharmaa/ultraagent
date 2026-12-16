---
{
  "id": "tool/schedules-create",
  "kind": "tool",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/schedules.ts",
    "person": "founders"
  },
  "promise": [
    "For a plain reminder, also put in say the short words sent at that time, as written with no further work, so write them for the moment they arrive; leave say out only when something must be looked up or done then.",
    "A time they name is on their clock even beside another city, unless the reminder is for that place; one already past today is tomorrow's: say so, never ask.",
    "An hour with no am or pm is the next one: never ask."
  ],
  "tool": {
    "parameters": {
      "theyNamedTheTime": "True if they gave the time, as a clock time or a delay ('in 2 minutes'). False for one you chose, which goes out in the daytime."
    }
  }
}
---
A reminder or scheduled job: once, at an interval, or on a calendar for wall-clock recurrence. A day's brief is briefs-set. Put the exact work asked for in prompt. For a plain reminder, also put in say the short words sent at that time, as written with no further work, so write them for the moment they arrive; leave say out only when something must be looked up or done then. A time they name is on their clock even beside another city, unless the reminder is for that place; one already past today is tomorrow's: say so, never ask. An hour with no am or pm is the next one: never ask. Then say each back in one line: when it goes and any condition.
