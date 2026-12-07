-- Development transport foundation. Apply separately after migrations 003/004.
BEGIN;

CREATE TABLE execution_commands (
  command_id UUID PRIMARY KEY,
  device_id UUID NOT NULL REFERENCES execution_devices(device_id) ON DELETE RESTRICT,
  owner_user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  request_hash CHAR(64) NOT NULL,
  request JSONB NOT NULL CHECK (jsonb_typeof(request) = 'object'),
  state VARCHAR(20) NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'delivered', 'admitted', 'rejected', 'indeterminate', 'expired')),
  receipt JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '5 minutes'),
  delivered_at TIMESTAMPTZ,
  acknowledged_at TIMESTAMPTZ,
  CHECK ((state IN ('admitted', 'rejected', 'indeterminate')) = (receipt IS NOT NULL))
);

-- Admission is not completion. Until terminal-run relay exists, admitted and
-- indeterminate commands deliberately continue blocking subsequent submissions.
CREATE UNIQUE INDEX execution_commands_unresolved_device_idx ON execution_commands(device_id)
  WHERE state IN ('queued', 'delivered', 'admitted', 'indeterminate');
CREATE INDEX execution_commands_owner_idx ON execution_commands(owner_user_id, created_at);

COMMIT;