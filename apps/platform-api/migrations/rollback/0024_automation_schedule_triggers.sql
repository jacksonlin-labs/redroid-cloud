DROP TABLE IF EXISTS automation_instance_ready_runs;

ALTER TABLE automation_schedules
    DROP CONSTRAINT IF EXISTS automation_schedules_trigger_check;

ALTER TABLE automation_schedules
    DROP COLUMN IF EXISTS params_json,
    DROP COLUMN IF EXISTS instance_ids_json,
    DROP COLUMN IF EXISTS trigger_type;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = '6759352e2978c0913222a865a393bdf178a95f669072352bc0e41dd3617de017'
  AND created_at = 1787158800000;
