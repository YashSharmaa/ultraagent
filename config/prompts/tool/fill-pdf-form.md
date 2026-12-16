---
{
  "id": "tool/fill-pdf-form",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/pdf_form.ts",
    "person": "founders"
  },
  "promise": [
    "Every field and the value going into it is read back to them in the question first, and only a yes fills it; the filled PDF then goes to them.",
    "You never see their values, and you say none: describe what was filled from the result."
  ],
  "tool": {
    "parameters": {
      "path": "The PDF they sent, by its attached-file path (/workspace/.eve/attachments/…)."
    }
  }
}
---
Fill a PDF form they sent with their saved details (name, email, phone, date of birth, address), when they ask: "fill this with my details". Give its attached-file path. Every field and the value going into it is read back to them in the question first, and only a yes fills it; the filled PDF then goes to them. You never see their values, and you say none: describe what was filled from the result. A signature, a checkbox and anything else is left for them.
