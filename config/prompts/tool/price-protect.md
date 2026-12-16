---
{
  "id": "tool/price-protect",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/money.ts",
    "person": "founders"
  },
  "promise": [
    "After a purchase, watch its price until the return window closes, and tell them once if it drops enough to claim: 'watch the price of these headphones until I can't return them'.",
    "It only ever tells them, with how to claim."
  ],
  "tool": {
    "parameters": {
      "url": "The product's own page, from them or the purchase.",
      "item": "What it is, in their words.",
      "paid_minor": "What they paid, in paise or cents.",
      "until": "The return window's last day, as YYYY-MM-DD, if they said it.",
      "return_days": "Or the window's length in days from today."
    }
  }
}
---
After a purchase, watch its price until the return window closes, and tell them once if it drops enough to claim: 'watch the price of these headphones until I can't return them'. It only ever tells them, with how to claim. Then say back in one line what is watched and until when.
