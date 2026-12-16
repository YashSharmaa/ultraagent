---
{
  "id": "tool/hand-upi-to-app",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/hand_upi_to_app.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {}
  }
}
---
On an Indian store's payment page that shows its own UPI payment (a Pay by UPI app link or a QR code), hand that payment to their UPI app: code reads the page's UPI link or its QR code, holds it to the page's total, and sends it to them with the payee and amount. Call it once the page shows the UPI payment, after the press that shows it was asked about. Then stop: they approve it in their app with their PIN, and nothing more is pressed.
