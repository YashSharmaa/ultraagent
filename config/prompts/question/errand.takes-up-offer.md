---
{
  "id": "question/errand.takes-up-offer",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/errands/control.ts takesUpQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "takes_up_offer",
    "whenTrue": "They say yes to it, ask for it to go on, or say how it should go on.",
    "whenFalse": "They greet, change the subject, ask something else, refuse it, or ask about something other than that offer.",
    "thresholds": {}
  }
}
---
Does what the person said in `person_said` accept or ask for the offer in `offer`, which was the last thing said to them?
