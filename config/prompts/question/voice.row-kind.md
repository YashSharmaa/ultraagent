---
{
  "id": "question/voice.row-kind",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts voiceRowQuestions",
    "person": "founders"
  },
  "slots": {
    "row": "number"
  },
  "question": {
    "kind": "choice",
    "questionId": "row_",
    "options": [
      {
        "value": "reminder",
        "description": "Remind the user, or someone through the user, of something at a time."
      },
      {
        "value": "call_someone",
        "description": "The user has to call or speak to someone."
      },
      {
        "value": "pay_a_bill",
        "description": "A bill or a fee to pay."
      },
      {
        "value": "book_something",
        "description": "Book a table, a ticket, a service or an appointment for the user."
      },
      {
        "value": "buy_something",
        "description": "Buy or order something."
      },
      {
        "value": "find_something",
        "description": "Find, look up or compare something, such as a plumber or a place."
      },
      {
        "value": "send_a_message",
        "description": "Write or send a message or an email to someone."
      }
    ],
    "thresholds": {}
  }
}
---
What kind of task is `row_{{row}}`, one line of the user's spoken to-do list?
