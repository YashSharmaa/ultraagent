---
{
  "id": "tool/report-options.task",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/cards.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {}
  }
}
---
Hand back the options you read, such as 3 to 5 products across at least two stores, or the places, stays or venues you compared, so they get one numbered card of them. Copy each field exactly as the page you read writes it, with that reading's evidence_id: the product's name, the price with its symbol, the rating and the delivery or stock line. Read each pick's own product page first. Anything a page does not show is left off, and an option whose name or price it does not show is dropped. Up to six, best first. Call it on its own, before show_photo and finish_task, and read what it kept and dropped.
