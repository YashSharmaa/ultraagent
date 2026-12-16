---
{
  "id": "tool/request-vault-setup",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/vault.ts",
    "person": "founders"
  },
  "promise": [
    "Supported kinds are login (email, phone, or username with a password or one-time-code method), address (structured delivery or billing address), contact (name, email, and phone), and totp (an authenticator app's setup key for one site, so its codes are made on our server and typed into that site's code field, never shown to anyone).",
    "Other kinds accept only kind and an optional label.",
    "Never put an email address, phone number, username, or secret in this setup request.",
    "You never see the link."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Send the person a one-time link for adding one supported item to their vault. Supported kinds are login (email, phone, or username with a password or one-time-code method), address (structured delivery or billing address), contact (name, email, and phone), and totp (an authenticator app's setup key for one site, so its codes are made on our server and typed into that site's code field, never shown to anyone). A login setup requires a descriptive label, identifierType, and the exact current website origin; a totp setup requires the exact website origin; they enter the actual identifier, secret or setup key on the page. Other kinds accept only kind and an optional label. Never put an email address, phone number, username, or secret in this setup request. Use ordinary non-secret contact details directly when they supplied them in chat. You never see the link. It goes to them directly, so add nothing afterwards.
