---
{
  "id": "tool/invoice-update",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/money.ts",
    "person": "founders"
  },
  "promise": [
    "An invoice of theirs by its number: paid, cancelled, or chase now (a reminder ready to send to the client, shown with Send, Paid and Later; it goes to the client only on their Send)."
  ],
  "tool": {
    "parameters": {
      "invoice": "Its number, as INV-2627-0007.",
      "action": "paid: the client paid; cancel: it is withdrawn; chase: show the reminder to send now."
    }
  }
}
---
An invoice of theirs by its number: paid, cancelled, or chase now (a reminder ready to send to the client, shown with Send, Paid and Later; it goes to the client only on their Send). Chasers also come by themselves the day after it was due.
