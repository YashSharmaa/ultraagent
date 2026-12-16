---
{
  "id": "tool/fill-from-vault",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/fill_from_vault.ts",
    "person": "founders"
  },
  "promise": [
    "Never supply vault fields, selectors, origins, or secret values.",
    "A saved contact or address is refused until share_details has their yes for this site with every detail it holds."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Fill a login, contact, traveler, or address form with an opaque handle returned by list_vault. Focus one control in the intended form first. Never supply vault fields, selectors, origins, or secret values. A saved contact or address is refused until share_details has their yes for this site with every detail it holds.
