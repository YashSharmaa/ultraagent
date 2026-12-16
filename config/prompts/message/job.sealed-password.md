---
{
  "id": "message/job.sealed-password",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/tasks.ts (sealedFor), last after what a code job about a locked file is told: the handle their password is sealed under (WS-02, HX45)",
    "person": "founders"
  },
  "slots": {
    "handle": {
      "trusted": {
        "maxLength": 4000,
        "form": "line"
      }
    }
  }
}
---
Their file's password is sealed for this job as {{handle}}. Give it, exactly as it is, to unlock_file with the locked file: you never see the password itself.
