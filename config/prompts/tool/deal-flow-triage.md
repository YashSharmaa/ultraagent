---
{
  "id": "tool/deal-flow-triage",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/investors.ts",
    "person": "founders"
  },
  "promise": [
    "Say one short line at most, and never list the decks yourself."
  ],
  "tool": {
    "parameters": {
      "provider": "\"google\" for Gmail, \"microsoft\" for Outlook."
    }
  }
}
---
Triage their deal flow: every deck that came to their mailbox since `since` (a week back unless they said), each read whole and scored against their thesis in code, and DocSend links named for what they are. It returns at once and the jobs carry on, on one card in their chat that changes in place and ends ranked, with buttons under each. Say one short line at most, and never list the decks yourself. With no thesis kept, ask for it first (thesis-set). They can ask other things meanwhile; "cancel the deck triage" is deal-flow-stop.
