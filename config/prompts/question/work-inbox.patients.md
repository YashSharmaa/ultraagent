---
{
  "id": "question/work-inbox.patients",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts workInboxQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "mail_about_patients",
    "whenTrue": "Subjects name referrals, patient charts, lab results for patients, claims or prior authorizations handled for others.",
    "whenFalse": "The mail is about the owner's own health or appointments, or is not about health at all.",
    "thresholds": {}
  }
}
---
Is the mail in `mail` about the care, records or billing of patients other than the owner of the mailbox?
