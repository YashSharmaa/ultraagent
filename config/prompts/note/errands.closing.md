---
{
  "id": "note/errands.closing",
  "kind": "note",
  "version": 3,
  "class": "behaviour",
  "owner": {
    "code": "core/errands/note.ts errandsNote",
    "person": "founders"
  },
  "promise": [
    "A change to a running job: adjust_task with its id (and its part, when the change is about one part).",
    "Their answer to a job's waiting question in words: answer_task.",
    "A reminder's new time or words, or a routine's new time or instructions: schedules-update with the id on its line.",
    "Pause, resume, cancel or keep going on any errand, watches, routines and reminders too: errand_control with its #n; it never changes a time or words.",
    "A pick from a finished errand above: start_task with kind browser on that pick's page."
  ]
}
---
A question that has nothing to do with these gets its answer now, as usual. A change to a running job: adjust_task with its id (and its part, when the change is about one part). Their answer to a job's waiting question in words: answer_task. A reminder's new time or words, or a routine's new time or instructions: schedules-update with the id on its line. Pause, resume, cancel or keep going on any errand, watches, routines and reminders too: errand_control with its #n; it never changes a time or words. A pick from a finished errand above: start_task with kind browser on that pick's page. Never say a job is done until its result has reached them.
