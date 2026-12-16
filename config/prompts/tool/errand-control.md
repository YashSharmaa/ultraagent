---
{
  "id": "tool/errand-control",
  "kind": "tool",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/errands.ts",
    "person": "founders"
  },
  "promise": ["It changes no time: schedules-update does."],
  "tool": {
    "parameters": {
      "errand": "Its #n, as the note shows it, without the #.",
      "part": "For cancel: one part of a job, by its place from 1."
    }
  }
}
---
Pause, resume, cancel or keep going on any errand of theirs by its #n in the note of what you carry (a job, a watch, a routine, a reminder or a loose end). keep_going picks up a job that stopped short (a limit, a fault, a question) where it got to, in the same #n; part cancels one part of a job and lets the rest run. It changes no time: schedules-update does.
