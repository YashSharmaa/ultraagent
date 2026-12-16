---
{
  "id": "question/health.carried",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/messaging/health.ts healthCarried",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "health_carried",
    "whenTrue": "The line keeps, however it is worded, a condition, an allergy or intolerance, a medicine, a pregnancy, a disability or a treatment that the message tells of.",
    "whenFalse": "The line keeps something else the message says: someone's chosen diet with no health reason given, a money rule, a place, a plan or a preference.",
    "thresholds": {}
  }
}
---
Does the line in `line`, which an assistant is about to keep, carry a fact about the physical or mental health of someone that the message in `message` states, even in other words, such as an allergy kept as a rule about food?
