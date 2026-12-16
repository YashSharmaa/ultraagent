---
{
  "id": "tool/agent-app-disconnect",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/agent_apps.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "app": "The app's id, from agent-apps."
    }
  }
}
---
Disconnect one AI app they connected, by its id from agent-apps, for "disconnect that app" or "stop my other assistant". It can no longer hand you anything. They are asked to confirm first, and told in fixed words, so add nothing afterwards.
