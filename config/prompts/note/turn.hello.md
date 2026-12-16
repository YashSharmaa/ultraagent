---
{
  "id": "note/turn.hello",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/context.ts turnNotes",
    "person": "founders"
  },
  "slots": {
    "ask": {
      "trusted": {
        "maxLength": 20000,
        "form": "text"
      }
    }
  }
}
---
This message only says hello. Answer in one line, with no line break: a hello of a few words and then this, word for word: "{{ask}}"
