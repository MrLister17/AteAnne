-- Additive only: indexes, no data or column changes (safe to roll the app back).
--
-- ReceiptAck(receiptId): every event load reads acks by receipt; the only index
-- led with memberId, so each load read the whole ReceiptAck table.
-- The member/asset/instruction columns back Restrict foreign keys: deleting a
-- member (retention purge, removing someone) checked each of them with a full
-- table scan. RateLimitBucket(windowStart): the daily cleanup deletes old buckets.
--
-- Plain CREATE INDEX takes a short write lock per table, fine at pilot size.
-- On a large production table, create them by hand first with
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS ... (outside a transaction); this
-- migration then does nothing for them.

CREATE INDEX IF NOT EXISTS "ReceiptAck_receiptId_idx" ON "ReceiptAck"("receiptId");
CREATE INDEX IF NOT EXISTS "Receipt_authorMemberId_idx" ON "Receipt"("authorMemberId");
CREATE INDEX IF NOT EXISTS "Receipt_payerMemberId_idx" ON "Receipt"("payerMemberId");
CREATE INDEX IF NOT EXISTS "FundingAck_memberId_idx" ON "FundingAck"("memberId");
CREATE INDEX IF NOT EXISTS "SnapshotShare_memberId_idx" ON "SnapshotShare"("memberId");
CREATE INDEX IF NOT EXISTS "SettlementEdge_fromMemberId_idx" ON "SettlementEdge"("fromMemberId");
CREATE INDEX IF NOT EXISTS "SettlementEdge_toMemberId_idx" ON "SettlementEdge"("toMemberId");
CREATE INDEX IF NOT EXISTS "PaymentInstruction_qrAssetId_idx" ON "PaymentInstruction"("qrAssetId");
CREATE INDEX IF NOT EXISTS "PaymentReport_recipientMemberId_idx" ON "PaymentReport"("recipientMemberId");
CREATE INDEX IF NOT EXISTS "PaymentReport_instructionId_idx" ON "PaymentReport"("instructionId");
CREATE INDEX IF NOT EXISTS "CashReport_recipientMemberId_idx" ON "CashReport"("recipientMemberId");
CREATE INDEX IF NOT EXISTS "Asset_ownerMemberId_idx" ON "Asset"("ownerMemberId");
CREATE INDEX IF NOT EXISTS "RateLimitBucket_windowStart_idx" ON "RateLimitBucket"("windowStart");
