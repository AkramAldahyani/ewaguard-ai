-- Chat requests stay capped at 500 output tokens. A monthly-quiz AI draft (no chat session, its own instruction
-- version) may reserve up to 6000 output tokens, because a structured draft of up to ten questions does not fit in 500.
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_outputTokenBound_check";
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_outputTokenBound_check" CHECK (
  "outputTokenBound" BETWEEN 1 AND 500
  OR (
    "sessionId" IS NULL
    AND "instructionVersion" LIKE 'ewaguard-monthly-quiz-draft-%'
    AND "outputTokenBound" BETWEEN 1 AND 6000
  )
);
