---
{
  "id": "tool/agent-ask",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/agent_peers.ts",
    "person": "founders"
  },
  "promise": [
    "Send their message to the AI agent at a domain they named, asked first every time with the domain and words; its answer is not theirs.",
    "Their yes past the cap."
  ],
  "tool": {
    "parameters": {
      "recipient": "Its domain, as they named it.",
      "words": "The exact message.",
      "id": "To carry on an exchange.",
      "newKey": "They said yes to its new key.",
      "fresh": "Their yes past the cap."
    }
  }
}
---
Send their message to the AI agent at a domain they named, asked first every time with the domain and words; its answer is not theirs.
