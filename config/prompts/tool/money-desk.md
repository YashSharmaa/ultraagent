---
{
  "id": "tool/money-desk",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/money.ts",
    "person": "founders"
  },
  "promise": [],
  "tool": {
    "parameters": {
      "action": "on: they asked to track their money or get a weekly money card; off: they asked to stop it; show: their card now ('how's my money this week?')."
    }
  }
}
---
Their money desk. on when they ask to keep track of their money or for a weekly money card: from then, a bank alert, bill or price notice they forward is kept for it in code, and every Monday at 9 their card says what went out, what came in, what is due with [Pay] and [Paid], price rises, invoices owed and subscriptions, every total exact. show sends the card now. off stops it. Then say in one line what it does, or nothing after show.
