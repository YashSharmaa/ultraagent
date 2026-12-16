-- The decision layer's chance that a read instructs whoever reads it (RSA85): asked once per outside
-- read of a job and kept on the read's own row, so a retake, a delivery or a second check never asks
-- it again. A read kept before this, or one of ours, has none.
ALTER TABLE "task_evidence" ADD COLUMN "steers" real;
