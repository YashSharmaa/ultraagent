---
{
  "id": "tool/money-note",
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
      "kind": "spent: money they paid; received: money paid to them; bill: something to pay by a day; payee: someone they pay on a day every month; subscription: a service charging them.",
      "title": "Who or what, in their words: 'the cook', 'the plumber', 'Netflix', 'Rent'.",
      "amount_minor": "The amount in paise or cents: ₹8,000 is 800000.",
      "currency": "Their market's unless they say.",
      "on": "The day it went out or came in, or a bill's due day, as YYYY-MM-DD.",
      "every_day": "For a payee: the day of the month they pay.",
      "upi": "A payee's or a bill's UPI ID (name@bank), exactly as they gave it."
    }
  }
}
---
Keep something about their money from their own words for their money card: 'I paid the plumber ₹1,500', 'Rent ₹32,000 due on the 5th', 'pay the cook ₹8,000 on the 1st every month, UPI cook@okaxis'. A payee is reminded on its day at 9 with a Pay button that opens their UPI app and a Paid button; nothing is paid here. Setting a payee turns their money desk on. Then say in one line what was kept.
