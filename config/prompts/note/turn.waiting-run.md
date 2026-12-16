---
{
  "id": "note/turn.waiting-run",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/context.ts turnNotes",
    "person": "founders"
  },
  "slots": {
    "run": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    },
    "question": "framed"
  }
}
---
A scheduled task of theirs is waiting on this question, which they have been asked: "{{question}}" If this message answers it, pass their answer to schedules-answer with runId {{run}}.
