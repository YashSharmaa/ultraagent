---
{
  "id": "tool/share-details",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/share_details.ts",
    "person": "founders"
  },
  "promise": [
    "On a booking whose total shows only after the form, fill it with fill_stand_ins first, continue, and call this on the page with the total, with that book_total and their: their real value for each detail, in this same call that asks."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Ask them, once for this site, before any of their name, email, phone, address or date of birth goes into it. List every detail the form needs. Until they say yes, browser_act will not put any of those into the site. On a booking whose total shows only after the form, fill it with fill_stand_ins first, continue, and call this on the page with the total, with that book_total and their: their real value for each detail, in this same call that asks. Nothing is typed before they say yes. One yes then covers their details and the final press, and after it this puts their details in place of the stand-ins itself.
