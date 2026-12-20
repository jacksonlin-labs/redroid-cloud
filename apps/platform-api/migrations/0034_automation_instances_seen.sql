-- T15-fix-1: instance.ready is for newly created instances. The platform
-- records when it first saw each Controller instance; a ready schedule fires
-- only for instances first seen after the schedule was created. Instances
-- listed at the first tick after this migration are stored as -infinity, so
-- they count as pre-existing for every schedule.
CREATE TABLE automation_instances_seen (
    instance_id varchar(128) PRIMARY KEY,
    first_seen_at timestamptz NOT NULL
);
