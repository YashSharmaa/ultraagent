---
{
  "id": "tool/report-findings",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/report_findings.ts",
    "person": "founders"
  },
  "promise": [],
  "tool": {
    "parameters": {
      "items.title": "As the mail or the event writes it: 'Airtel postpaid bill'.",
      "items.date": "Its day, such as when it is due, as YYYY-MM-DD.",
      "items.amount": "The amount as it is written, with its symbol: '₹1,299'.",
      "items.evidence_id": "The evidence_id of the reading that shows it."
    }
  }
}
---
Hand back the things you found in their mail or calendar, such as each bill with its due date and amount, so the next steps act on exactly these. Copy each as the reading writes it, with that reading's evidence_id. An item its reading does not show is dropped. Call it once, before finish_task, and read what it kept.
