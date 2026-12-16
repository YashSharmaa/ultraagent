---
{
  "id": "tool/agent-request-answer",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/agent_peers.ts",
    "person": "founders"
  },
  "promise": [
    "Asked first; it does nothing else.",
    "Their yes past the cap."
  ],
  "tool": {
    "parameters": {
      "request": "From agent-requests.",
      "to": "The sender's web address.",
      "answer": "Their exact words. Leave out to decline.",
      "fresh": "Their yes past the cap."
    }
  }
}
---
Answer an agent's request with the exact words they decided, or decline. Asked first; it does nothing else.
