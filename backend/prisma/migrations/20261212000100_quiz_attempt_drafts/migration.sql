-- Additive: unsubmitted answer selections so employees can resume an open quiz attempt.
-- Drafts are never graded and must be cleared in the same update that submits the attempt.
ALTER TABLE "quiz_attempts"
  ADD COLUMN "draftAnswers" JSONB,
  ADD COLUMN "draftSavedAt" TIMESTAMPTZ(3);
ALTER TABLE "quiz_attempts" ADD CONSTRAINT attempt_draft_cleared CHECK (
  status <> 'SUBMITTED' OR ("draftAnswers" IS NULL AND "draftSavedAt" IS NULL)
);
