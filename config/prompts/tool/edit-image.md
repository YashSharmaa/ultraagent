---
{
  "id": "tool/edit-image",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/edit_image.ts",
    "person": "founders"
  },
  "promise": [
    "Edit a photo they sent (path: its attached-file path, exactly) or a picture made here (picture: \"same but at night\", never redrawn) as they asked, and send it back marked as made with AI: a style, the light, a background, removing something.",
    "If it shows a real person, edit it only when they said it is them or theirs to edit, and set their_own; otherwise ask that first.",
    "Never use it unless they asked for an edit.",
    "True only if they said the person in it is them, or theirs to edit."
  ],
  "tool": {
    "parameters": {
      "picture": "\"last\" or its id.",
      "shows_a_person": "True if the photo shows a real person's face or body.",
      "their_own": "True only if they said the person in it is them, or theirs to edit."
    }
  }
}
---
Edit a photo they sent (path: its attached-file path, exactly) or a picture made here (picture: "same but at night", never redrawn) as they asked, and send it back marked as made with AI: a style, the light, a background, removing something. Say what to change, with nothing about who they are. If it shows a real person, edit it only when they said it is them or theirs to edit, and set their_own; otherwise ask that first. Never use it unless they asked for an edit.
