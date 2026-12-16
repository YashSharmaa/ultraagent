---
{
  "id": "question/agent-mail.name-not-one-person",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/agent-mail/handle-reading.ts nameQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "name_not_one_person",
    "whenTrue": "The name as a whole is, or reads as, a company, shop, bank, airline or other brand, or a brand with a word after it; a job, a team or a desk, such as support, help, billing, delivery or admin; a government office or service; or people who work for `product`.",
    "whenFalse": "The name as a whole reads as one person's own first name and surname, even where one of its words is also a brand's, a place's or an everyday word.",
    "thresholds": {}
  }
}
---
Someone signed up with the name in `name`, and every address made for them is a form of it. Could a stranger who gets an email from them take that name as a whole to be an organisation, a role, a brand, a government body or the staff of `product`, rather than one person's own name?
