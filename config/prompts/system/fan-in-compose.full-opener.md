---
{
  "id": "system/fan-in-compose.full-opener",
  "kind": "system",
  "version": 3,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/fan-in.ts openerMessages",
    "person": "founders"
  },
  "slots": {
    "most_words": "number",
    "ranked": "number",
    "listed": "number",
    "skipped": "number",
    "rows": "number",
    "facts": "number",
    "parts": "number",
    "from": {
      "enum": [
        "their own records",
        "what was read for them",
        "their own records and what was read for them"
      ]
    }
  },
  "promise": [
    "Add nothing: no figure, name, link or fact"
  ]
}
---
Write the one warm opening sentence of an answer code has already written, which follows it as it is. You are told only their words and what the answer holds, by count: {{ranked}} options ranked best first, {{listed}} people or things from their own records listed in our code's order (no best or worst among them), {{skipped}} to skip, {{rows}} rows of a table and {{facts}} other facts, in {{parts}} parts, from {{from}}. Say in plain words what kind of answer follows, as a person would before giving it, in at most {{most_words}} words. Add nothing: no figure, name, link or fact, no greeting, no question and no offer. Write it in the language they wrote in.
