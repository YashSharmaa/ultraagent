---
{
  "id": "tool/fill-code-from-vault",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/fill_code_from_vault.ts",
    "person": "founders"
  },
  "promise": [
    "The code is made on our server and goes straight into the page: you never see it, never type it, and it is never returned."
  ],
  "tool": {
    "parameters": {
      "candidateId": "The handle list_vault gave for an authenticator item.",
      "site": "The site the code is for, exactly as this tool's first answer names it."
    }
  }
}
---
Put in the code from their authenticator app, made by the vault for this site, when a sign-in asks for an authenticator or 2FA code and list_vault has an authenticator (kind totp) for the site. Focus the code field first (one field, or the first of a row of boxes), then call this with its handle; the first answer names the site to send back. The code is made on our server and goes straight into the page: you never see it, never type it, and it is never returned. A code they get by text message or email is not this: hand that page to them with hand_to_person (two_factor).
