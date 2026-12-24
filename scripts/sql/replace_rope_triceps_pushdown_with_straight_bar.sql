-- Replace Rope Triceps Pushdown with Straight Bar Triceps Pushdown
-- in the active UPPER_A and UPPER_B templates.
--
-- Safe to re-run:
--   * creates the target catalog item only when it does not exist;
--   * accepts only an existing target with the expected metadata;
--   * updates only the two named prescriptions;
--   * retains the old catalog row and deactivates it only when nothing references it.
--
-- Historical session_exercises are intentionally not modified.
-- Execute this single DO block in a database transaction.

DO $replace_rope_triceps$
DECLARE
    v_old_exercise_id UUID;
    v_new_exercise_id UUID;
    v_expected_prescriptions INTEGER;
    v_updated_prescriptions INTEGER;
    v_verified_prescriptions INTEGER;
BEGIN
    SELECT id
      INTO v_old_exercise_id
      FROM public.exercise_catalog
     WHERE code = 'ROPE_TRICEPS_PUSHDOWN'
     FOR UPDATE;

    IF v_old_exercise_id IS NULL THEN
        RAISE EXCEPTION 'Expected catalog item ROPE_TRICEPS_PUSHDOWN was not found.';
    END IF;

    SELECT id
      INTO v_new_exercise_id
      FROM public.exercise_catalog
     WHERE code = 'STRAIGHT_BAR_TRICEPS_PUSHDOWN'
     FOR UPDATE;

    IF v_new_exercise_id IS NULL THEN
        INSERT INTO public.exercise_catalog (
            code,
            name,
            category,
            movement_pattern,
            equipment,
            laterality,
            measurement_type,
            muscle_groups,
            description,
            active
        )
        VALUES (
            'STRAIGHT_BAR_TRICEPS_PUSHDOWN',
            'Straight Bar Triceps Pushdown',
            'strength',
            'elbow_extension',
            'cable',
            'bilateral',
            'reps',
            '["triceps"]'::jsonb,
            'Use a straight bar attachment. Keep elbows close to the torso and control the return.',
            TRUE
        )
        RETURNING id INTO v_new_exercise_id;
    ELSE
        IF NOT EXISTS (
            SELECT 1
              FROM public.exercise_catalog
             WHERE id = v_new_exercise_id
               AND name = 'Straight Bar Triceps Pushdown'
               AND category = 'strength'
               AND movement_pattern = 'elbow_extension'
               AND equipment = 'cable'
               AND laterality = 'bilateral'
               AND measurement_type = 'reps'
               AND muscle_groups = '["triceps"]'::jsonb
        ) THEN
            RAISE EXCEPTION
                'STRAIGHT_BAR_TRICEPS_PUSHDOWN exists with unexpected metadata; refusing to overwrite it.';
        END IF;

        UPDATE public.exercise_catalog
           SET active = TRUE
         WHERE id = v_new_exercise_id;
    END IF;

    SELECT COUNT(*)
      INTO v_expected_prescriptions
      FROM public.exercise_prescriptions ep
      JOIN public.workout_templates wt ON wt.id = ep.template_id
     WHERE (
            (wt.code = 'UPPER_A' AND ep.code = 'UA_ROPE_TRICEPS_PUSHDOWN')
         OR (wt.code = 'UPPER_B' AND ep.code = 'UB_ROPE_TRICEPS_PUSHDOWN')
     )
       AND ep.exercise_id IN (v_old_exercise_id, v_new_exercise_id);

    IF v_expected_prescriptions <> 2 THEN
        RAISE EXCEPTION
            'Expected exactly 2 matching Upper prescriptions linked to the old or new exercise; found %.',
            v_expected_prescriptions;
    END IF;

    UPDATE public.exercise_prescriptions ep
       SET exercise_id = v_new_exercise_id
      FROM public.workout_templates wt
     WHERE wt.id = ep.template_id
       AND (
            (wt.code = 'UPPER_A' AND ep.code = 'UA_ROPE_TRICEPS_PUSHDOWN')
         OR (wt.code = 'UPPER_B' AND ep.code = 'UB_ROPE_TRICEPS_PUSHDOWN')
       )
       AND ep.exercise_id = v_old_exercise_id;

    GET DIAGNOSTICS v_updated_prescriptions = ROW_COUNT;

    SELECT COUNT(*)
      INTO v_verified_prescriptions
      FROM public.exercise_prescriptions ep
      JOIN public.workout_templates wt ON wt.id = ep.template_id
     WHERE (
            (wt.code = 'UPPER_A' AND ep.code = 'UA_ROPE_TRICEPS_PUSHDOWN')
         OR (wt.code = 'UPPER_B' AND ep.code = 'UB_ROPE_TRICEPS_PUSHDOWN')
     )
       AND ep.exercise_id = v_new_exercise_id;

    IF v_verified_prescriptions <> 2 THEN
        RAISE EXCEPTION
            'Verification failed: expected 2 Upper prescriptions on Straight Bar Triceps Pushdown; found %.',
            v_verified_prescriptions;
    END IF;

    -- Keep the old catalog record available whenever any data still references it.
    UPDATE public.exercise_catalog old_exercise
       SET active = FALSE
     WHERE old_exercise.id = v_old_exercise_id
       AND NOT EXISTS (
            SELECT 1 FROM public.exercise_prescriptions ep
             WHERE ep.exercise_id = v_old_exercise_id
       )
       AND NOT EXISTS (
            SELECT 1 FROM public.session_exercises se
             WHERE se.exercise_id = v_old_exercise_id
                OR se.substituted_for_exercise_id = v_old_exercise_id
       )
       AND NOT EXISTS (
            SELECT 1 FROM public.exercise_alternatives ea
             WHERE ea.original_exercise_id = v_old_exercise_id
                OR ea.alternative_exercise_id = v_old_exercise_id
       );

    RAISE NOTICE
        'Straight Bar Triceps Pushdown is active in UPPER_A and UPPER_B. Prescription rows updated: %.',
        v_updated_prescriptions;
END;
$replace_rope_triceps$;
