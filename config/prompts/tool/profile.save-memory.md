---
{
  "id": "tool/profile.save-memory",
  "kind": "tool",
  "version": 3,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/profile-memory.ts",
    "person": "founders"
  },
  "promise": [
    "said, the default, is something they told you. rule is a standing rule they set for how something is handled, such as any invoice over $5,000 goes to my accountant first: it applies unasked from then on, and only they can set one. inferred is what you worked out from how they act and they never said.",
    "Never on your own guess.",
    "The last day this holds, as YYYY-MM-DD, when it only holds for a while: a trip, a temporary address, a job ending.",
    "With on: true only when they asked you to check in on them after it, or said yes when you offered to.",
    "Not for health."
  ],
  "tool": {
    "parameters": {
      "kind": "said, the default, is something they told you. rule is a standing rule they set for how something is handled, such as any invoice over $5,000 goes to my accountant first: it applies unasked from then on, and only they can set one. inferred is what you worked out from how they act and they never said.",
      "relies_on": "The numbers of entries this leans on, such as who their accountant is for a rule that sends something to them.",
      "until": "The last day this holds, as YYYY-MM-DD, when it only holds for a while: a trip, a temporary address, a job ending.",
      "on": "For an occasion coming up in their life or a loved one's that a friend would ask about afterwards, such as an interview, an exam, a launch, a match, a birthday or a wedding: its day on their clock as YYYY-MM-DD, with THH:MM whenever they said a time, as in 2026-11-14T10:00. Then text is the occasion in a few of their words, such as job interview at Northwind, with no day or time in it. It is kept as something coming up, which you are reminded of near the day and they see on their memory page.",
      "check_in": "With on: true only when they asked you to check in on them after it, or said yes when you offered to. Never on your own guess.",
      "need": "Their standing need: diet, access (getting about, seeing, hearing) or budget. Not for health."
    }
  }
}
---
Save one short note about them, as they said it, and an occasion coming up in their life with its day in on. Use profile__correct_memory instead when it changes something you already hold.
