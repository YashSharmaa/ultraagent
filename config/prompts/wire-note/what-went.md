---
{
  "id": "wire-note/what-went",
  "kind": "wire-note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/ports/llm-route/model.ts (withWhatWentNote, the run after a first bubble went early); its words via core/ports/llm-route/notes.ts",
    "person": "founders"
  },
  "slots": {
    "sentinel": {
      "enum": [
        "[[work]]"
      ]
    }
  },
  "promise": [
    "Your last message above has already been sent to the person, exactly as written.",
    "Never repeat what was already sent, never say it again in other words, and never write {{sentinel}}."
  ]
}
---
Your last message above has already been sent to the person, exactly as written. Carry on from where it ends: tools are available, so use them if they help, or answer directly. Never repeat what was already sent, never say it again in other words, and never write {{sentinel}}.
