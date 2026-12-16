---
{
  "id": "question/job-kind.follows-up",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/job-kind.ts followsUpQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "follows_up_earlier_job",
    "whenTrue": "It changes or adds to that job, or asks for more of the same: fewer or other options, another day, a part left out, the same again for someone else.",
    "whenFalse": "It is a new ask that stands on its own, even on a similar subject, or it is about something else.",
    "thresholds": {}
  }
}
---
Does what the person said in `person_asked` change, narrow, widen or add to the earlier job in `earlier_job`, so that it only makes sense with that job's request?
