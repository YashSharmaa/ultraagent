---
{
  "id": "question/result.file-form",
  "kind": "question",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "core/documents/file-form.ts fileFormReading",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "result_file_form",
    "options": [
      {
        "value": "pdf",
        "description": "They ask for the result itself as a PDF."
      },
      {
        "value": "word",
        "description": "They ask for the result itself as a Word document."
      },
      {
        "value": "sheet",
        "description": "They ask for the result itself as a spreadsheet, such as Excel or a CSV."
      },
      {
        "value": "deck",
        "description": "They ask for the result itself as slides, a slide deck or a presentation: making slides or a deck of it is asking for one."
      },
      {
        "value": "none",
        "description": "They ask for no file of the result: a file is only named as something to read, compare or use, or no file is named."
      }
    ],
    "thresholds": {
      "formFrom": {
        "value": 0.8,
        "safe": "up"
      }
    }
  }
}
---
In any language, does their message in `message` ask for the result of what they asked us to find out to come as a file, and of which kind? A file they attach, name as a source, ask us to read or compare, or ask how to work with is not the result.
