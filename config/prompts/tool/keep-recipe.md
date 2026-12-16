---
{
  "id": "tool/keep-recipe",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/compute/keep-recipe.ts",
    "person": "founders"
  },
  "promise": [
    "Keep the code that just did this job as a draft recipe, only when the assignment asks to keep it or make it reusable: our code reads the files off this machine, and the person is asked in their chat, in fixed words, before it is ever kept.",
    "Say in your reply that a draft is waiting for their yes, and nothing else about it.",
    "What each run reads into /workspace/in, under the name your code opens: newest_file (the newest file of those kinds they send, by its types), same_file (this exact file, by its sha256) or connector (bring_connector_data's request, read only)."
  ],
  "tool": {
    "parameters": {
      "name": "What they will call it, in their words: 'statement check'.",
      "folder": "The folder your code is in, under /workspace.",
      "entry": "The file that runs it, under the folder.",
      "files": "Every file of the code it needs, under the folder, the entry among them.",
      "files.items": "A path under the folder, such as main.py or lib/parse.py.",
      "inputs": "What each run reads into /workspace/in, under the name your code opens: newest_file (the newest file of those kinds they send, by its types), same_file (this exact file, by its sha256) or connector (bring_connector_data's request, read only).",
      "figures.name": "The figure's id in /workspace/results.json.",
      "figures.label": "Their words for it: 'total spend'.",
      "figures.currency": "For money: its ISO code.",
      "made": "Files each run makes, each directly in out/ (out/payouts.xlsx), with a title.",
      "page": "A page spec each run writes in out/, drawn as their dashboard page."
    }
  }
}
---
Keep the code that just did this job as a draft recipe, only when the assignment asks to keep it or make it reusable: our code reads the files off this machine, and the person is asked in their chat, in fixed words, before it is ever kept. Run it once first so you know it works: each run starts fresh, reads its inputs from /workspace/in under the names given, writes its figures to /workspace/results.json and its files to /workspace/out, and has no network. Say in your reply that a draft is waiting for their yes, and nothing else about it.
