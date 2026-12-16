---
{
  "id": "question/moment.mentions",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/memory/moments.ts momentQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "mentions_upcoming_occasion",
    "whenTrue": "A one-off occasion that matters to them, with its day: an interview, a pitch or a talk they give, an exam, a launch, a match or a race, a show they are in, a party, a wedding, a first day, a move or a trip, and hard ones too, such as an operation or a funeral.",
    "whenFalse": "No day, or it is already over, routine or logistics (a meeting, a standup, a call, an errand, a delivery, a bill, a booking, a reminder), a public event they only follow, small talk, or a question.",
    "thresholds": {}
  }
}
---
Does the person's newest message in `conversation` mention an occasion coming up in their own life or a loved one's, on a day they name or that can be worked out, that a friend would ask about afterwards? Saying yes to the assistant's offer to check in about one counts.
