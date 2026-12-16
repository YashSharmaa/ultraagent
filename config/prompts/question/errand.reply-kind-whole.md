---
{
  "id": "question/errand.reply-kind-whole",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/monitors/errand.ts errandWholeReplyQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "errand_reply_kind_whole",
    "options": [
      {
        "value": "acknowledged",
        "description": "All it says is that the message was received, or a ticket or case was opened, and it gives no answer yet, even if it says when one will come."
      },
      {
        "value": "answer",
        "description": "It answers what was asked, anywhere in its text."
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
This is the whole text of an automatic reply to an email the person sent someone to ask for something, in `mail`: who it is from, its subject and its text, with lines quoting earlier mail left out. Its first lines may only say the message was received while an answer, a request or a refusal follows below them, so read all of it. What kind of reply is it?
