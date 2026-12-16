---
{
  "id": "tool/subscription-cancel",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/money.ts",
    "person": "founders"
  },
  "promise": [
    "They are asked first, naming the service and the site, and the press that cancels is asked about again in the browser.",
    "Only for a service we don't know: the site they said it is on, as 'cult.fit'."
  ],
  "tool": {
    "parameters": {
      "service": "The service, as their money card or they name it: 'Netflix'.",
      "site": "Only for a service we don't know: the site they said it is on, as 'cult.fit'."
    }
  }
}
---
Cancel one of their subscriptions on its own site, in the browser: 'cancel Netflix'. They are asked first, naming the service and the site, and the press that cancels is asked about again in the browser. It may need them to sign in, which they do themselves. Nothing else on their account changes.
