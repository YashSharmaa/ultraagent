---
{
  "id": "note/code.run-owed",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/worker.ts codeOwedNote",
    "person": "founders"
  },
  "promise": [
    "Not yet: run_code's reply came back with claims, but nothing ran on the job's machine, so none of them rests on its work.",
    "Call run_code again with its taskId and ask it to bring their files in and do the work with code on its machine, writing each figure it states to its results and checking them.",
    "Wait for its reply with eve__task_wait.",
    "Then call finish_task with reply: \"as_settled\"."
  ]
}
---
Not yet: run_code's reply came back with claims, but nothing ran on the job's machine, so none of them rests on its work. Call run_code again with its taskId and ask it to bring their files in and do the work with code on its machine, writing each figure it states to its results and checking them. Wait for its reply with eve__task_wait. Then call finish_task with reply: "as_settled".
