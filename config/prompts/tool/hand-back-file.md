---
{
  "id": "tool/hand-back-file",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/code-agent/tools/hand_back_file.ts",
    "person": "founders"
  },
  "promise": [
    "If it is refused, the reason says what to change."
  ],
  "tool": {
    "parameters": {
      "path": "A file you made, under /workspace/out.",
      "version": "An earlier version's id from bring_file's list, to hand it back exactly as it was: how to undo a change.",
      "original": "One of their own kept files by name, to hand it back exactly as they sent it.",
      "title": "What it is, in their words, such as 'March statement, cleaned'.",
      "name": "The file name they get, such as budget.xlsx. Defaults to the file's own name. The same name as an earlier file makes this its next version.",
      "made_from": "The kept file's name, or the version's id, that this was made from: formulas that were theirs stay, and it is named as that file's next version.",
      "source_evidence": "bring_page_file's evidence_id, when this is a file from a page, so they see where it came from."
    }
  }
}
---
Hand a file back to them with your result: a file you made under /workspace/out, an earlier version by its id (to undo a change), or their own file unchanged. It is checked first: no macros, scripts, embedded objects, links to other files or data connections, every formula safe or theirs and calculated, and no card number in full. If it is refused, the reason says what to change. It returns a file_id for made_files and an evidence_id for claims about it.
