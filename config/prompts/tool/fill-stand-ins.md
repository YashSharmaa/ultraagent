---
{
  "id": "tool/fill-stand-ins",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/fill_stand_ins.ts",
    "person": "founders"
  },
  "promise": [
    "Never for a card, password or code, and never after they said yes to this site.",
    "Only when they asked to book, order or buy: on a booking whose total only shows after a details form, fill the form's name, email, phone, address or birthday fields with made-up stand-ins, so you can continue and read the total with nothing of theirs given to the site.",
    "On the page with the total, call share_details with that book_total once: their yes covers their details and the final press."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Only when they asked to book, order or buy: on a booking whose total only shows after a details form, fill the form's name, email, phone, address or birthday fields with made-up stand-ins, so you can continue and read the total with nothing of theirs given to the site. Stand-ins are fixed placeholders, not their details or ones made up for them, so a rule against inventing details does not cover them. Nothing is asked. Then continue with browser_act. On the page with the total, call share_details with that book_total once: their yes covers their details and the final press. Never for a card, password or code, and never after they said yes to this site.
