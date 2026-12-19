-- Issue #1268 — moderation evidence retention, appeal window, and redaction.
--
-- Adds the closure/redaction columns consumed by
-- indexer/src/api/moderation-routes.ts (closedAt stamping + appeal-window
-- enforcement) and the retention sweep in indexer/src/archive.ts
-- (redactExpiredModerationEvidence). No tables or enum types are created
-- here; they already exist from 20260825000000_moderation_workflow.
--
-- Retention semantics (docs/guides/moderation-evidence-retention.md):
--   * closedAt            — set when a case reaches APPROVED/REJECTED; the
--                           30-day appeal window and the 180-day evidence
--                           retention window both run from this timestamp.
--   * evidenceRedactedAt  — set on ModerationCase / ModerationReport /
--                           ModerationAppeal when their evidence was redacted
--                           in place by the retention sweep.
--   * reasonRedactedAt    — set on ModerationDecision when its free-text
--                           reason was replaced by the retention placeholder.
--                           The decision row itself (previous/new state, actor,
--                           timestamp) is never deleted.

ALTER TABLE "ModerationCase" ADD COLUMN "closedAt" TIMESTAMP,
                             ADD COLUMN "evidenceRedactedAt" TIMESTAMP;

ALTER TABLE "ModerationReport" ADD COLUMN "evidenceRedactedAt" TIMESTAMP;

ALTER TABLE "ModerationDecision" ADD COLUMN "reasonRedactedAt" TIMESTAMP;

ALTER TABLE "ModerationAppeal" ADD COLUMN "evidenceRedactedAt" TIMESTAMP;

-- Retention sweep lookups: closed cases not yet redacted, and per-row
-- redaction bookkeeping on reports/decisions/appeals.

CREATE INDEX "ModerationCase_closedAt_evidenceRedactedAt_idx" ON "ModerationCase"("closedAt", "evidenceRedactedAt");
CREATE INDEX "ModerationReport_evidenceRedactedAt_idx" ON "ModerationReport"("evidenceRedactedAt");
CREATE INDEX "ModerationDecision_reasonRedactedAt_idx" ON "ModerationDecision"("reasonRedactedAt");
CREATE INDEX "ModerationAppeal_evidenceRedactedAt_idx" ON "ModerationAppeal"("evidenceRedactedAt");

COMMENT ON COLUMN "ModerationCase"."closedAt" IS 'Issue #1268: terminal-decision timestamp; appeal window (30d) and evidence retention window (180d) run from here. Null while the case is open/reopened.';
COMMENT ON COLUMN "ModerationCase"."evidenceRedactedAt" IS 'Issue #1268: set when the retention job redacted this case''s report/appeal evidence in place.';
COMMENT ON COLUMN "ModerationReport"."evidenceRedactedAt" IS 'Issue #1268: set when this report''s description/reporterAddress were redacted in place.';
COMMENT ON COLUMN "ModerationDecision"."reasonRedactedAt" IS 'Issue #1268: set when this decision''s free-text reason was replaced by the retention placeholder; states/actor/timestamp remain.';
COMMENT ON COLUMN "ModerationAppeal"."evidenceRedactedAt" IS 'Issue #1268: set when this appeal''s statement/appellantAddress were redacted in place.';
