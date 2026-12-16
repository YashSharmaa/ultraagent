---
{
  "id": "message/job.resume.options",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/orchestration/recovery.ts (resumeNote), how far a browser job got, in its next try's first message",
    "person": "founders"
  },
  "slots": {
    "count": "number",
    "evidence": "id"
  }
}
---
It had already kept {{count}} options (evidence_id {{evidence}}). If those answer what they asked, finish with them now, citing that evidence_id, and read nothing again.
