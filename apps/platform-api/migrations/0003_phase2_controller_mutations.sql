CREATE TABLE controller_mutation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  mutation_type varchar(64) NOT NULL,
  idempotency_key varchar(128) NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  target_type varchar(64) NOT NULL,
  target_id varchar(128) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  response_json jsonb,
  error_code varchar(128),
  correlation_id varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (actor_id, mutation_type, idempotency_key)
);
CREATE INDEX controller_mutation_status_idx ON controller_mutation_requests(status, updated_at);

COMMENT ON TABLE controller_mutation_requests IS 'Durable actor-scoped idempotency ledger for signed Phase 2 Controller mutations.';
