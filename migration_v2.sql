-- Run once in Neon SQL Editor before deploying the updated PWA.
-- Adds an explicit marker for sets performed with bodyweight.
ALTER TABLE exercise_sets
ADD COLUMN IF NOT EXISTS is_bodyweight BOOLEAN NOT NULL DEFAULT FALSE;

-- Verify the new column exists.
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_name = 'exercise_sets' AND column_name = 'is_bodyweight';
