---
{
  "id": "question/agent-mail.handle-not-one-person",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/agent-mail/handle-reading.ts handleQuestions",
    "person": "founders"
  },
  "slots": {
    "handle": "framed"
  },
  "question": {
    "kind": "predicate",
    "questionId": "address_",
    "whenTrue": "The part before .ua reads as a company, shop, bank, airline or other brand; as a job, a team or a desk, such as support, help, billing, delivery or admin; as a government office or service; or as people who work for `product`, such as its team, staff or help.",
    "whenFalse": "The part before .ua reads as one person's own name: a first name, a surname, an initial and a surname, or a first name and surname run together.",
    "thresholds": {}
  }
}
---
Could a stranger who gets an email from {{handle}}@ take it to come from an organisation, a role, a brand, a government body or the staff of `product`, rather than from one person?
