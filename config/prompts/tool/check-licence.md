---
{
  "id": "tool/check-licence",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/code-agent/tools/check_licence.ts",
    "person": "founders"
  },
  "promise": [
    "Run it only when this says allowed; otherwise tell them in its own words that it was held, and do the job another way."
  ],
  "tool": {
    "parameters": {
      "folder": "The project's folder on this machine, such as /workspace/in/tool."
    }
  }
}
---
Before running code from a project you did not write yourself (a repository or a package someone sent or that was fetched), check its licence by its folder under /workspace. Run it only when this says allowed; otherwise tell them in its own words that it was held, and do the job another way.
