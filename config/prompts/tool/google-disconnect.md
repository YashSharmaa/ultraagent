---
{
  "id": "tool/google-disconnect",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/connections.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {}
  }
}
---
Disconnect their Google account, or with `account` just that one of their Google accounts: take its access back at Google, delete what was kept of it here, and stop any background work that was using Google. They are asked to confirm first. They are told in fixed words, so add nothing afterwards.
