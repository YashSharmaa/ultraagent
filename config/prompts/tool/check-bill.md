---
{
  "id": "tool/check-bill",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/check_bill.ts",
    "person": "founders"
  },
  "promise": [
    "Answer from what it gives back; never add up a bill yourself."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Redo the sums of a bill, invoice or receipt from a photo: give every line as printed (description, quantity, rate, amount), the subtotal, any discount, each tax in taxes with its kind and percent (CGST and SGST are two), any round-off, the total as printed, and the supplier, invoice date, terms and due date if shown. Use it whenever they ask whether a bill is right, what it comes to, or whether to pay. Answer from what it gives back; never add up a bill yourself.
