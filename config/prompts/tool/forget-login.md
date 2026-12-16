---
{
  "id": "tool/forget-login",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/forget_login.ts",
    "person": "founders"
  },
  "promise": [
    "It only takes away, so never ask first."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Forget a sign-in kept for a site with "keep me signed in", when they ask ("forget my login for Amazon", "sign me out of Zomato for good"). Name the site as they did. It only takes away, so never ask first. Their passwords in the vault are not touched.
