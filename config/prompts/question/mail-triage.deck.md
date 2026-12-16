---
{
  "id": "question/mail-triage.deck",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/work/questions.ts triageQuestions",
    "person": "founders"
  },
  "slots": {
    "thread": "framed"
  },
  "question": {
    "kind": "predicate",
    "questionId": "t",
    "whenTrue": "It says a deck, a pitch, slides or a presentation is attached or linked for them.",
    "whenFalse": "It shares no deck: it may carry another file, such as an invoice, a contract or a photo, or none at all.",
    "thresholds": {}
  }
}
---
Does this email share a pitch deck or a presentation for the owner to look at?
<email_thread>
{{thread}}
</email_thread>
