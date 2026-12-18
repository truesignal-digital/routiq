-- Stock counts, #843 (owner decision 2026-12-17: recount when the store moved,
-- even when the moves net to zero):
-- remember which state of the store balance a count was made against, so an
-- approval can refuse a count the balance has moved past instead of
-- overwriting the movements made in between.
--
-- bucket_row_version is stock_buckets.row_version when count-stock ran, read
-- under the bucket's row lock. Every write to a bucket bumps its row_version
-- (saveBucket), so "same version" means "no movement since the count".
--
-- Nullable, with no backfill: a count made before this migration has no
-- recorded version, and approve-stock-count refuses it with STOCK_COUNT_STALE
-- (fail closed). It can still be rejected and counted again.
--
-- No new grant: routiq_app already has SELECT, INSERT, UPDATE on
-- stock_counts (0057). Idempotent, so migration-replay.test.ts can re-apply
-- the file.

ALTER TABLE "stock_counts" ADD COLUMN IF NOT EXISTS "bucket_row_version" integer;
