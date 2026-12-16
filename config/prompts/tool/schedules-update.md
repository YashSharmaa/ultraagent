---
{
  "id": "tool/schedules-update",
  "kind": "tool",
  "version": 4,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/schedules.ts",
    "person": "founders"
  },
  "promise": [
    "True only if they named this exact time.",
    "An hour with no am or pm keeps its day and am or pm: never ask."
  ],
  "tool": {
    "parameters": {
      "theyNamedTheTime": "True only if they named this exact time."
    }
  }
}
---
A reminder's new time or words (say), a routine's new time or instructions (prompt), or status: paused, active (resumes) or deleted. An hour with no am or pm keeps its day and am or pm: never ask.
