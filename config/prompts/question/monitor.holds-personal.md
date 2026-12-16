---
{
  "id": "question/monitor.holds-personal",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/monitors/resolution.ts publicCheckQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "holds_personal",
    "whenTrue": "It names or points to a particular person or their own case.",
    "whenFalse": "It is a general question anyone could ask.",
    "thresholds": {}
  }
}
---
Does the text in `query` hold anything about a particular person: a name, a booking, an account, a number, an address, a date of their own?
