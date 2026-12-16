---
{
  "id": "tool/people-send",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/people-send.ts",
    "person": "founders"
  },
  "slots": {
    "name": {
      "enum": [
        "{{name}}"
      ]
    }
  },
  "promise": [
    "Always asks them first, naming each thing.",
    "Never what someone else sent them."
  ],
  "tool": {
    "parameters": {
      "to": "Who, as for people-say: a connection's name or handle, or a group here.",
      "things": "Each thing to send, by its file name or title as it was made or sent to them here (\"Goa budget.xlsx\", \"Trip summary\"). Make the thing first (make_document and the like) and name it here.",
      "words": "A short line to go with them, as they'd say it. Optional."
    }
  }
}
---
Send things of theirs to someone they're connected to on {{name}}, or to one of their groups here: a file or picture made here, a document you made for this ("send mum the Goa budget sheet", "make a summary of my trip and send it to @x": make it first, then name it here). Always asks them first, naming each thing. Never what someone else sent them.
