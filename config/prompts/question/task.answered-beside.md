---
{
  "id": "question/task.answered-beside",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/task.ts answeredBesideQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "tool_already_answers_job",
    "whenTrue": "The tool's result covers what they asked: the same figures, checks, file or answer the job would produce, or the job only checks again, confirms or digs into something the result already says.",
    "whenFalse": "The job asks for something the person asked that the tool's result does not hold: pages on the web, live prices, another file, another person's details, or a separate ask.",
    "thresholds": {}
  }
}
---
Does the result in `tool_result` already answer what the person asked in `person_asked`, so the job in `job` would only redo, re-check, confirm or narrow part of it?
