---
{
  "id": "tool/profile.correct-memory",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/profile-memory.ts",
    "person": "founders"
  },
  "promise": [
    "Write only what they changed: eating fish does not mean eating meat, and it says nothing about anyone else."
  ],
  "tool": {
    "parameters": {
      "index": "The number of the entry that changed.",
      "text": "What holds now, in full, in a sentence or two."
    }
  }
}
---
Change something you hold when they correct or update it, such as she eats fish now. It replaces that entry and keeps the old wording as history. Write only what they changed: eating fish does not mean eating meat, and it says nothing about anyone else. Their other entries stay as they are.
