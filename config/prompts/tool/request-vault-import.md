---
{
  "id": "tool/request-vault-import",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/vault.ts",
    "person": "founders"
  },
  "promise": [
    "Never ask them to send the CSV or any password in chat.",
    "You never see the link."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Send the person a one-time link for bulk-importing login credentials from a Chrome or Google Password Manager CSV into the encrypted vault. Use this when they want to import or migrate several browser passwords. Never ask them to send the CSV or any password in chat. You never see the link. It goes to them directly, so add nothing afterwards.
