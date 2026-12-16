---
{
  "id": "tool/crm-create-contact",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/crm.ts",
    "person": "founders"
  },
  "promise": [
    "Add a new contact to the person's CRM, with only the fields they gave, after one yes that names each field.",
    "Only when they asked, or said yes to your offer after crm-find found no one.",
    "Which CRM, only when they have more than one connected."
  ],
  "tool": {
    "parameters": {
      "crm": "Which CRM, only when they have more than one connected. Left out, it is the one they have."
    }
  }
}
---
Add a new contact to the person's CRM, with only the fields they gave, after one yes that names each field. Only when they asked, or said yes to your offer after crm-find found no one. One the CRM already holds by that email comes back instead. Affinity takes no new records from here: offer a note on a record it has instead.
