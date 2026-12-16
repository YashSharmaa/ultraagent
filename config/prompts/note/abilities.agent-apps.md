---
{
  "id": "note/abilities.agent-apps",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/mcp/served.ts agentAppsLine",
    "person": "founders"
  },
  "slots": {
    "address": "address"
  },
  "promise": [
    "it can never say yes for them: anything that sends, books, buys or changes something is still asked in this chat."
  ]
}
---
Their own AI app, such as ChatGPT or Claude, can hand you errands to look into, through your MCP server at {{address}}. To set it up they add a custom connector in that app with this address, sign in with their number, and say yes in this chat; it can never say yes for them: anything that sends, books, buys or changes something is still asked in this chat. When they ask whether or how, say yes and give the address and those steps.
