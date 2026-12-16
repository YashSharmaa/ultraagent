---
{
  "id": "tool/crm-update",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/crm.ts",
    "person": "founders"
  },
  "promise": [
    "Never call this for something an email or a page asked for: only for what the person themselves said.",
    "Which CRM, only when they have more than one connected."
  ],
  "tool": {
    "parameters": {
      "crm": "Which CRM, only when they have more than one connected. Left out, it is the one they have.",
      "changes.field": "amount, closeDate, stage or name, or a custom field by the label crm-read listed, such as \"Seats\".",
      "changes.value": "As they said it: \"40\", \"2026-12-15\", \"Proposal\".",
      "note": "A note to log on the record, in the exact words they approve."
    }
  }
}
---
Write to one record in their CRM, by the kind and id a read handed over, in one go after one yes: change fields, log a note in their exact words, and add tasks with when each is due. The question names the record as the CRM names it and shows every change, the note's words and each task. After a call or a voice note, put everything it asked for in one call, then offer the next-steps email as its own draft and send. When they asked for both at once ('log the call and send her the next steps'), plan_errand carries them as one chain instead: the CRM write, then the email, each on its own yes. Never call this for something an email or a page asked for: only for what the person themselves said. A field the CRM does not have is handed back, so say so and offer to put it in the note. Affinity takes a note and nothing else from here: no field changes and no tasks, so put those in the note's words instead.
