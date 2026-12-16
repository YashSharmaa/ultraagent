---
{
  "id": "tool/intro-ask",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/investors.ts",
    "person": "founders"
  },
  "promise": [
    "Ask someone they know for a warm intro: a short ask and a forwardable blurb in their voice, as a chain that sends it only after their yes on its exact words, watches for the reply, and when the intro lands drafts the thank-you and a first note to the new person, each sent only on its own yes."
  ],
  "tool": {
    "parameters": {
      "provider": "\"google\" for Gmail, \"microsoft\" for Outlook.",
      "who": "Whom they want to meet, such as \"their head of partnerships\"."
    }
  }
}
---
Ask someone they know for a warm intro: a short ask and a forwardable blurb in their voice, as a chain that sends it only after their yes on its exact words, watches for the reply, and when the intro lands drafts the thank-you and a first note to the new person, each sent only on its own yes. It is said back with [Start] and [No]: say nothing more.
