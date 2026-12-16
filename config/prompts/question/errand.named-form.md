---
{
  "id": "question/errand.named-form",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/errands/words.ts namedFormQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_for_a_page_or_file",
    "whenTrue": "They named that form: 'make it a page', 'put it in a doc', 'as a spreadsheet', 'a PDF I can send', 'a page I can share with my team'.",
    "whenFalse": "They said nothing about the form, or asked for a card, a list, options or a message.",
    "thresholds": {}
  }
}
---
In `person_asked`, did the person ask for the answer to come as a page, a document, a file, a spreadsheet, a PDF or a report they can open or share?
