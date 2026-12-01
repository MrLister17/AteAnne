ALTER TABLE "Receipt" ADD COLUMN "participantMemberIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Receipt" ADD CONSTRAINT "receipt_equal_participant_selection" CHECK (
  cardinality("participantMemberIds") = 0 OR ("equalSplit" AND cardinality("participantMemberIds") <= 20)
);

CREATE TABLE "QuickSplitSave" (
  "actorId" TEXT NOT NULL REFERENCES "Actor"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "scope" VARCHAR(40) NOT NULL,
  "key" VARCHAR(64) NOT NULL,
  "fingerprint" CHAR(64) NOT NULL,
  "eventId" TEXT NOT NULL REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "receiptId" TEXT NOT NULL,

  CONSTRAINT "QuickSplitSave_pkey" PRIMARY KEY ("actorId", "scope", "key")
);

CREATE INDEX "QuickSplitSave_eventId_idx" ON "QuickSplitSave"("eventId");

ALTER TABLE "QuickSplitSave" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "QuickSplitSave" FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "QuickSplitSave" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "QuickSplitSave" FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE ALL ON TABLE "QuickSplitSave" FROM service_role;
  END IF;
END $$;
