-- A signed payment record's AP2 export (P6, the p6-p7 cold check): the same approval as an SD-JWT
-- signed by itself, kept beside the record so its hash and signature stay as they were. Every
-- record kept before this has no AP2 form, so each stays empty.
ALTER TABLE "pay_records" ADD COLUMN "ap2" text;
