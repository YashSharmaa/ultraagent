---
{
  "id": "question/mail-triage.why",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/work/questions.ts triageQuestions",
    "person": "founders"
  },
  "slots": {
    "thread": "framed",
    "sentence": "framed"
  },
  "question": {
    "kind": "choice",
    "questionId": "t",
    "options": [],
    "listed": {
      "description": "{{sentence}}",
      "at": "start"
    },
    "thresholds": {}
  }
}
---
Which sentence of this email says best what the sender wants from the mailbox owner?
<email_thread>
{{thread}}
</email_thread>
