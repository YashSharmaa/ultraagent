---
{
  "id": "tool/slack-post",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/slack.ts",
    "person": "founders"
  },
  "promise": [
    "Only when they asked you to, with words they agreed to.",
    "Every post asks them first, naming where it goes and showing the exact words, and their yes is to exactly that."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Post a message as the person in a Slack conversation slack-conversations or slack-read handed over, or reply in a thread with its threadId. Only when they asked you to, with words they agreed to. Every post asks them first, naming where it goes and showing the exact words, and their yes is to exactly that. Mentions and links are posted as plain text.
