---
{
  "id": "wire-note/tools-on",
  "kind": "wire-note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/ports/llm-route/model.ts (withToolsOnNote, the re-run with tools on after the work sentinel); its words via core/ports/llm-route/notes.ts",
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
    "Never write {{sentinel}}."
  ]
}
---
Tools are available for this request after all. Use them if they help, or answer directly. Never write {{sentinel}}.
