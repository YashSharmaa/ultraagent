---
{
  "id": "question/work-inbox.organization",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts workInboxQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "mailbox_of_health_organization",
    "whenTrue": "It reads as staff mail there: colleagues, patients, labs, pharmacies or insurers writing to the practice, or the domain in `mailbox_domain` is the organization's.",
    "whenFalse": "It reads as one person's own mail, which can include their own appointment reminders, test results or bills from their doctor.",
    "thresholds": {}
  }
}
---
Does the mail in `mail` arrive in an inbox belonging to a clinic, hospital, medical practice or health plan?
