UPDATE instance_leases
SET status = 'reclaimed',
    grace_until = NULL,
    reaper_owner = NULL,
    reaper_lease_until = NULL,
    reaper_next_attempt_at = NULL,
    last_error = NULL,
    updated_at = (
        SELECT instances.updated_at
        FROM instances
        WHERE instances.id = instance_leases.instance_id
    )
WHERE status IN ('active', 'grace', 'reclaiming')
  AND instance_id IN (
      SELECT id
      FROM instances
      WHERE observed_state = 'deleted'
  );
