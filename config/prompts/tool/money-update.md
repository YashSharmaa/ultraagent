---
{
  "id": "tool/money-update",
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
      "item": "Its number on their newest money card.",
      "action": "paid: they paid it; not_mine: take it off their card; stop: a payee they no longer pay."
    }
  }
}
---
Change a row on their newest money card by its number: '2 is paid', '1 isn't mine', 'stop the cook's reminder' (use the payee's number). Their card changes in place.
