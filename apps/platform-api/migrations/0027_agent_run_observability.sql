-- T20: step summaries, screenshot refs, and cooperative cancel for live replay.
ALTER TABLE agent_steps
    ADD COLUMN thinking_summary text;

ALTER TABLE agent_steps
    ADD COLUMN result_summary text;

ALTER TABLE agent_steps
    ADD COLUMN screenshot_ref varchar(2048);

ALTER TABLE agent_runs
    ADD COLUMN cancel_requested boolean NOT NULL DEFAULT false;
