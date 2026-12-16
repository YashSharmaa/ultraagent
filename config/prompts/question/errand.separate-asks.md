---
{
  "id": "question/errand.separate-asks",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/errands/words.ts separateAsksQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "parts_are_separate_asks",
    "whenTrue": "They asked for unrelated things in one message: a trip and a company filing, a gift and a dentist, two different questions.",
    "whenFalse": "The parts are pieces of one request split to run side by side: one bank, store, city, date or source each, or steps toward one answer.",
    "thresholds": {}
  }
}
---
Do the entries in `parts` of `job` answer two or more separate requests of the person in `person_asked`, each a different goal they would want answered, tracked and cancelled on its own?
