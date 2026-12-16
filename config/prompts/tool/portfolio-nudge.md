---
{
  "id": "tool/portfolio-nudge",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/investors.ts",
    "person": "founders"
  },
  "promise": [],
  "tool": {
    "parameters": {
      "provider": "\"google\" for Gmail, \"microsoft\" for Outlook."
    }
  }
}
---
Draft a short nudge in their voice to each company on their newest portfolio card that hasn't sent its update, saved in their Drafts. Nothing is sent: then call mail-send-drafts with the drafts this returns.
