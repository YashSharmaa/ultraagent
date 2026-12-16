---
{
  "id": "tool/deal-flow-draft",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/investors.ts",
    "person": "founders"
  },
  "promise": [
    "Draft replies to decks on their newest deal flow card, by the row numbers they see: a kind pass (`pass`), specific to each deck with one line on why, never a template; or an ask for a call (`call`)."
  ],
  "tool": {
    "parameters": {
      "provider": "\"google\" for Gmail, \"microsoft\" for Outlook."
    }
  }
}
---
Draft replies to decks on their newest deal flow card, by the row numbers they see: a kind pass (`pass`), specific to each deck with one line on why, never a template; or an ask for a call (`call`). Each is saved in their Drafts in their voice, and nothing is sent: then call mail-send-drafts with the drafts this returns. After a pass is sent, offer to mark each as passed in their CRM (crm-update, naming the records).
