---
{
  "id": "note/errands.time-not-ended",
  "kind": "note",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/errands.ts (errand_control's approval), a pause or a cancel of a reminder or a routine their words were read as not asking for, beside a time they named",
    "person": "founders"
  },
  "promise": [
    "Nothing changed: errand_control only pauses, resumes or ends #{{errand}}, and their message does not ask to {{action}} it.",
    "For a new time or new words, call schedules-update with id {{id}}; if they meant something else, leave #{{errand}} as it is."
  ],
  "slots": {
    "errand": "number",
    "action": { "enum": ["pause", "cancel"] },
    "id": "id"
  }
}
---
Nothing changed: errand_control only pauses, resumes or ends #{{errand}}, and their message does not ask to {{action}} it. For a new time or new words, call schedules-update with id {{id}}; if they meant something else, leave #{{errand}} as it is.
