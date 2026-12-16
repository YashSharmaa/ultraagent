---
{
  "id": "tool/offer-next",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/errands.ts",
    "person": "founders"
  },
  "promise": [
    "Their yes, the Yes button under your reply or a thumbs-up then brings you back to do exactly that, for 12 hours.",
    "Never for a question that only asks for information or for something already done; one per reply."
  ],
  "tool": {
    "parameters": {
      "line": "The offer as your reply says it.",
      "tool": "The tool a yes calls, by its name.",
      "values": "What you would call it with: amounts, dates, people, words.",
      "errand": "The #n it is about, if any."
    }
  }
}
---
When your reply ends by offering one specific thing you would do next ('Want me to set a reminder for 9am?'), call this first with the tool a yes would call and its exact values. Their yes, the Yes button under your reply or a thumbs-up then brings you back to do exactly that, for 12 hours. Never for a question that only asks for information or for something already done; one per reply.
