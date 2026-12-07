-- Non-destructive remote review workspace. Apply after 006, separately from startup.
BEGIN;
ALTER TABLE execution_commands ADD COLUMN observation JSONB;
ALTER TABLE execution_commands ADD COLUMN observed_at TIMESTAMPTZ;
ALTER TABLE execution_commands ADD COLUMN cancellation_requested_at TIMESTAMPTZ;
CREATE TABLE execution_command_artifacts (
  command_id UUID NOT NULL REFERENCES execution_commands(command_id) ON DELETE RESTRICT,
  artifact_name VARCHAR(100) NOT NULL,
  content BYTEA NOT NULL CHECK (octet_length(content) <= 4194304),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (command_id, artifact_name)
);
COMMIT;