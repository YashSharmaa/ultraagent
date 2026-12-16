---
{
  "id": "tool/fill-from-link",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/fill_from_link.ts",
    "person": "founders"
  },
  "promise": [
    "Never provide or read card details, or substitute a personal/shipping ZIP for the card's billing ZIP.",
    "Supply only its ID, an owned browser session, and the total amount in minor units and lowercase currency just observed at checkout."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Fill a standard card checkout with an approved Link spend request. Supply only its ID, an owned browser session, and the total amount in minor units and lowercase currency just observed at checkout. The tool retrieves credentials and billing ZIP from the signed-in user's wallet, verifies approval and merchant origin, and fills them server-side. Never provide or read card details, or substitute a personal/shipping ZIP for the card's billing ZIP. For hosted payment fields, supply the exact current pageUrl and CSS field bindings observed without reading values; include postal_code for a billing ZIP input and optional frameUrl to disambiguate inputs across frames. Combined expiration requires MM/YY or MM/YYYY. Supported processor frames include Braintree, Shopify, PayPal card fields, and Stripe. Without bindings, focus a same-origin card field for native autofill. This does not submit a purchase; verify the merchant and total again before submitting. Shared Payment Tokens, Link Pay Tokens, and recurring requests are unsupported here.
