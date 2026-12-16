---
{
  "id": "tool/list-vault",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/list_vault.ts",
    "person": "founders"
  },
  "promise": [
    "Never returns secret values."
  ],
  "tool": {
    "parameters": {}
  }
}
---
List safe metadata and opaque handles for saved logins, contact or traveler details, addresses, and authenticators (kind totp, one per site, for fill_code_from_vault). Check this before declaring that routine form information is missing. Never returns secret values.
