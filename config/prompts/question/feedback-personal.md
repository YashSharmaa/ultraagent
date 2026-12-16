---
{
  "id": "question/feedback-personal",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": { "code": "agent/lib/feedback/draft.ts draftReading", "person": "founders" },
  "question": {
    "kind": "predicate",
    "questionId": "feedback_points_at_someone",
    "whenTrue": "It holds a person's or a business's name, a phone number, an email, a street address, a link, a username, an account, order, booking or card number, a date of birth, or words taken from their own emails, files, messages or notes.",
    "whenFalse": "It only describes what the assistant or the product did or failed to do, in general words, with any such detail written as its kind in square brackets, such as [a name] or [a date].",
    "thresholds": { "clearBelow": { "value": 0.2, "safe": "down" } }
  }
}
---
Does the note in `draft` hold anything that could point at a person, or anything from their own private content?
