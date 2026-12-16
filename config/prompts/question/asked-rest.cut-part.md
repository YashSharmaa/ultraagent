---
{
  "id": "question/asked-rest.cut-part",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/judge/asked-rest.ts askedRestQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "cut_part_was_asked_for",
    "whenTrue": "It answers a question of theirs, or holds items of a list or set they asked for, that the sent part does not.",
    "whenFalse": "The sent part answers everything they asked; the cut part is only extra detail, an aside, a caveat or an offer.",
    "thresholds": {
      "askedFrom": {
        "value": 0.5,
        "safe": "down"
      }
    }
  }
}
---
Does the cut part hold something the person asked for, so that without it a question of theirs goes unanswered or a list they asked for is short?
