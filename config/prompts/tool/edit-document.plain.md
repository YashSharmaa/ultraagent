---
{
  "id": "tool/edit-document.plain",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/documents.ts",
    "person": "founders"
  },
  "promise": [
    "Change a Word (.docx) or Excel (.xlsx) file they sent, and send them the changed copy: exact words replaced in a Word file (as a person reads them, across formatting) or paragraphs added at its end; a cell set or a row added in a workbook (text and numbers only: a cell set loses any formula it had)."
  ],
  "tool": {
    "parameters": {
      "path": "The file they sent, by its attached-file path (/workspace/.eve/attachments/…)."
    }
  }
}
---
Change a Word (.docx) or Excel (.xlsx) file they sent, and send them the changed copy: exact words replaced in a Word file (as a person reads them, across formatting) or paragraphs added at its end; a cell set or a row added in a workbook (text and numbers only: a cell set loses any formula it had). Their own file is left as it was. Say what was not found, from this result.
