---
{
  "id": "tool/pay-by-upi",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/pay.ts",
    "person": "founders"
  },
  "promise": [
    "They get a button that opens their UPI app with exactly that filled in, and they approve it there with their PIN: nothing is paid here, and you can't see whether they paid.",
    "Never ask for their PIN, and never say it is paid."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Hand a UPI payment to someone they name, in India, to their own UPI app: "pay the cook ₹8,000 for this month". Give the payee's UPI ID (an address like name@bank, from them or from something they sent), the payee's name, the amount in paise and a short note. They get a button that opens their UPI app with exactly that filled in, and they approve it there with their PIN: nothing is paid here, and you can't see whether they paid. Never ask for their PIN, and never say it is paid.
