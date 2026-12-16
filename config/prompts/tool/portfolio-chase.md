---
{
  "id": "tool/portfolio-chase",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/investors.ts",
    "person": "founders"
  },
  "promise": [
    "It only reads."
  ],
  "tool": {
    "parameters": {
      "provider": "\"google\" for Gmail, \"microsoft\" for Outlook."
    }
  }
}
---
Chase this month's portfolio updates: which of the companies they back sent theirs (with dates) and which didn't, as one card in their chat that ticks off in place as updates arrive, with [Draft the nudges]. It only reads. Then offer the nudges (portfolio-nudge) for the ones that didn't send.
