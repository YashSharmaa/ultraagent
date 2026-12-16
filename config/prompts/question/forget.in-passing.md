---
{
  "id": "question/forget.in-passing",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/messaging/unsend.ts inPassingQuestions",
    "person": "founders"
  },
  "slots": {
    "number": "number"
  },
  "question": {
    "kind": "predicate",
    "questionId": "in_passing_",
    "whenTrue": "Message {{number}} answers or deals with another subject, and `forgotten` is only a word in it: taken out, the message still says what it was for.",
    "whenFalse": "Message {{number}} is about `forgotten` itself: what is kept, known, said or asked about them or it, or little is left once they are taken out.",
    "thresholds": {}
  }
}
---
Is message {{number}} in `messages` about something else, naming `forgotten` only in passing?
