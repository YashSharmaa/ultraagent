---
{
  "id": "tool/check-kept",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/code-agent/tools/check_kept.ts",
    "person": "founders"
  },
  "promise": [
    "For a deck, `changed_parts` should name only the slides you were asked to change."
  ],
  "tool": {
    "parameters": {
      "theirs": "Their own file as it came, on this machine, such as /workspace/in/document-3f2a9c81d0.xlsx.",
      "edited": "The file you made from it, such as /workspace/out/budget.xlsx."
    }
  }
}
---
Check what of their own Word, Excel or PowerPoint file survived your edit, before you hand it back. Our code compares their original with your edited file part by part and counts what each holds: sheets, hidden sheets, formulas, named ranges, charts, pivot tables, drop-downs, conditional formats, sparklines, shapes, pictures, comments, tables, slicers; slides, notes, layouts, charts, SmartArt, animations; comments, tracked changes, footnotes, headers. Anything in `lost` is gone from their file: put it back, or tell them plainly what was lost. For a deck, `changed_parts` should name only the slides you were asked to change. Cite its evidence_id in the claim that says what was kept.
