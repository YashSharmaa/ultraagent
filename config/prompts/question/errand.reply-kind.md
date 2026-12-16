---
{
  "id": "question/errand.reply-kind",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/monitors/errand.ts errandReplyQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "errand_reply_kind",
    "options": [
      {
        "value": "acknowledged",
        "description": "It says the message was received, or a ticket or case was opened, and gives no answer yet, even if it says when one will come."
      },
      {
        "value": "answer",
        "description": "It answers what was asked."
      },
      {
        "value": "partial",
        "description": "It answers part of it, or answers and says more will follow."
      },
      {
        "value": "needs_you",
        "description": "It asks the person for something before it can answer: details, a document, a booking number, a call."
      },
      {
        "value": "declined",
        "description": "It says they cannot or will not help with this, or sends the person somewhere else."
      },
      {
        "value": "away",
        "description": "An out-of-office or away notice."
      }
    ],
    "thresholds": {}
  }
}
---
This is a reply to an email the person sent someone to ask for something, in `mail`: who it is from, whether its headers mark it automatic, its subject and its first words. What kind of reply is it?
