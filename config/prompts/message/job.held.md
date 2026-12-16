---
{
  "id": "message/job.held",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/orchestration/recovery.ts (heldEvidenceNote), what a resumed job already read, in its next try's first message",
    "person": "founders"
  }
}
---
Before a restart or a pause on our side, an earlier try of this job read these, as our own tools recorded them. Cite their evidence_id where they back a claim, read only what is still missing, and do not read them again:
