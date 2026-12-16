---
{
  "id": "tool/upload-file",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/upload_file.ts",
    "person": "founders"
  },
  "promise": [
    "It never submits the form: press Submit or Continue afterwards with browser_act, which asks about anything that commits them.",
    "Never upload a file the assignment does not name."
  ],
  "tool": {
    "parameters": {
      "ref": "The file field's ref, or the ref of the button that opens its file chooser.",
      "file_path": "Their file, by the attached-file path the assignment gives (/workspace/.eve/attachments/…).",
      "confirm": "The file's name and the site, exactly as this tool's first answer gives them."
    }
  }
}
---
Upload a file they sent into a site's file field, such as a CV into a job form: the ref of the file field (or of the button that opens its chooser), and the attached-file path the assignment gives for their file. The first answer names the file and the site to send back in confirm; then they are asked, by name. It never submits the form: press Submit or Continue afterwards with browser_act, which asks about anything that commits them. Never upload a file the assignment does not name.
