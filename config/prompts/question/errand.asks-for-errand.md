---
{
  "id": "question/errand.asks-for-errand",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/errands/control.ts asksForErrandQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_for_errand",
    "whenTrue": "They name that work and ask for it to continue, restart, or be done after all.",
    "whenFalse": "They ask about something else that shares a word with it, greet, ask a new question, or only mention it.",
    "thresholds": {}
  }
}
---
Does what the person said in `person_said` ask for the earlier piece of work named in `job` to go on, start again or be finished?
