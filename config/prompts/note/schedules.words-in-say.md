---
{
  "id": "note/schedules.words-in-say",
  "kind": "note",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/schedules.ts savedChangeSet (schedules-update's approval), a new prompt for a reminder that sends its own words",
    "person": "founders"
  },
  "promise": [
    "Nothing changed: this reminder sends its own words, with no model, and never runs its prompt.",
    "For its new words, call schedules-update again with id {{id}}, the words to send in say and no prompt, and the rest of the change as it was."
  ],
  "slots": {
    "id": "id"
  }
}
---
Nothing changed: this reminder sends its own words, with no model, and never runs its prompt. For its new words, call schedules-update again with id {{id}}, the words to send in say and no prompt, and the rest of the change as it was.
