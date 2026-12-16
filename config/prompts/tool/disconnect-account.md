---
{
  "id": "tool/disconnect-account",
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
Disconnect one of their other accounts ("microsoft", "slack", "notion", "hubspot", "attio", "affinity", "linkedin", "granola", "fathom", "fireflies", "linear", "github", "stripe" or "salesforce"), or with `account` just that one of several there: delete what was kept of it here, take its access back where the vendor allows, and stop any background work that was using it. They are asked to confirm first. They are told in fixed words, so add nothing afterwards. For Google, use google-disconnect.
