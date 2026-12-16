---
{
  "id": "tool/invoice-make",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/money.ts",
    "person": "founders"
  },
  "promise": [
    "Their client's email, only if they gave it.",
    "The client's GSTIN or ABN, only if they gave it.",
    "An HSN or SAC code, only if they gave one.",
    "True only when they said the price includes GST."
  ],
  "tool": {
    "parameters": {
      "client": "Who it is for, as they named them.",
      "client_email": "Their client's email, only if they gave it.",
      "client_tax_id": "The client's GSTIN or ABN, only if they gave it.",
      "client_state": "India: the client's two-digit GST state code, if they named the state and no GSTIN.",
      "lines.unit_minor": "One unit's price in paise or cents, before tax: ₹45,000 is 4500000.",
      "lines.code": "An HSN or SAC code, only if they gave one.",
      "rate_percent": "The GST or tax rate they said, as a percent: 18. Left out, the market's usual.",
      "prices_include_tax": "True only when they said the price includes GST.",
      "seller_name": "Their name or business name, if they gave it now.",
      "seller_tax_id": "Their own GSTIN or ABN, if they gave it now.",
      "seller_upi": "Their own UPI ID to be paid at, if they gave it now."
    }
  }
}
---
Make an invoice they asked for, as a PDF from our own template: 'invoice Northwind ₹45,000 for October branding, 18% GST'. Give the client, each line and its price before tax, and the rate they said; every figure (CGST and SGST inside one state, IGST across states, Australia's GST, the total and the total in words) is worked out in code and read back from the file before it goes to them, with a UPI QR code where they have a UPI ID. Their own name, GSTIN or ABN and UPI ID are kept for next time: ask once if not known. It goes to them, not the client. Then say the total and anything taken as true or missing, in two lines at most.
