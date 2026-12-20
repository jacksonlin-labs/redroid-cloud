-- T20-fix-1: a human takeover asks the running Agent to stop at its next
-- check and hand the device back. One live control session per device is
-- enforced by control_session_active_device_uidx, so the human cannot
-- acquire until the Agent's session is released; this flag is how the
-- takeover reaches the loop.
ALTER TABLE agent_runs
    ADD COLUMN takeover_requested boolean NOT NULL DEFAULT false;
