---
{
  "id": "tool/scam-check",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/circles.ts",
    "person": "founders"
  },
  "promise": [
    "It never says a message is safe, and neither should you.",
    "The message's own words, only when they came as a picture or pasted text."
  ],
  "tool": {
    "parameters": {
      "text": "The message's own words, only when they came as a picture or pasted text."
    }
  }
}
---
For "is this a scam?", "is this real?", or a forwarded message asking for an OTP, a payment, a link to click or KYC: it checks the message for the signs a scam shows and sends them its answer itself, in fixed words in their language. It never says a message is safe, and neither should you. Give the message's words if you have them from a picture; leave them out for the newest forward.
