---
{
  "id": "message/job.held.made",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/orchestration/recovery.ts (heldEvidenceNote), what a resumed job already read, in its next try's first message",
    "person": "founders"
  },
  "slots": {
    "id": "id",
    "what": {
      "enum": [
        "options",
        "file readback",
        "execution"
      ]
    }
  }
}
---
- evidence_id {{id}}: {{what}}
